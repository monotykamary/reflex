import UIKit
import WebKit
import XCTest
@testable import Reflex

final class StreamInputTests: XCTestCase {
    func testMagicKeyboardChordsAndCancellation() {
        var keys = StreamKeyboard()
        XCTAssertEqual(keys.press(227, text: ""), [
            .desktopKey(type: "keydown", key: "Meta", code: "MetaLeft", mods: .init(meta: true))
        ])
        XCTAssertEqual(keys.press(227, text: ""), [])
        XCTAssertEqual(keys.sync(.command), [])
        XCTAssertEqual(keys.press(6, text: "c"), [
            .desktopKey(type: "keydown", key: "c", code: "KeyC", mods: .init(meta: true))
        ])
        XCTAssertEqual(keys.releaseAll(), [
            .desktopKey(type: "keyup", key: "c", code: "KeyC", mods: .init(meta: true)),
            .desktopKey(type: "keyup", key: "Meta", code: "MetaLeft", mods: .init())
        ])
        XCTAssertTrue(keys.release(6).isEmpty)
        XCTAssertTrue(keys.releaseAll().isEmpty)
        XCTAssertEqual(keys.sync([.control, .shift]).count, 2)
        XCTAssertEqual(keys.press(80, text: ""), [
            .desktopKey(type: "keydown", key: "ArrowLeft", code: "ArrowLeft", mods: .init(ctrl: true, shift: true))
        ])
        XCTAssertEqual(keys.press(80, text: ""), [
            .desktopKey(type: "keydown", key: "ArrowLeft", code: "ArrowLeft", mods: .init(ctrl: true, shift: true, isRepeat: true))
        ])
        XCTAssertEqual(keys.releaseAll().count, 3)
    }

    @MainActor
    func testMouseMappingAndZoom() {
        XCTAssertEqual(StreamInputView.domButton(.primary), 0)
        XCTAssertEqual(StreamInputView.domButton(.secondary), 2)
        XCTAssertEqual(StreamInputView.domButton(.init(rawValue: 4)), 1)
        XCTAssertNil(StreamInputView.domButton(.init(rawValue: 8)))
        let state = RemoteDesktopState(desktop: DemoFixtures.desktops[0])
        let size = CGSize(width: 800, height: 600)
        let view = StreamInputView(input: .init(remote: state, canvasSize: size, mode: .relative))
        view.frame = CGRect(origin: .zero, size: size)
        XCTAssertEqual(view.position(.zero), .zero)
        state.zoomScale = 2
        state.panOffset = CGSize(width: 40, height: -30)
        XCTAssertEqual(view.position(CGPoint(x: 440, y: 270)), CGPoint(x: 0.5, y: 0.5))
        view.input = .init(remote: state, canvasSize: size, mode: .deck)
        XCTAssertNil(view.position(.zero))
        XCTAssertFalse(view.canBecomeFirstResponder)
    }

    @MainActor
    func testWebKitPointerSequence() async throws {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 800, height: 600))
        let result = try await web.evaluateJavaScript("""
        (() => {
          document.body.innerHTML = '<div id="surface" style="position:fixed;inset:25% 0"></div>';
          \(VoxlDesktopWebView.pointerScript)
          const events = [];
          for (const type of ['pointerdown','pointermove','pointerup','wheel','keydown','keyup']) {
            targetEl().addEventListener(type, e => events.push(
              e instanceof KeyboardEvent ? [type, e.code, e.shiftKey].join('/') :
              e instanceof WheelEvent ? [type,e.deltaX,e.deltaY].join('/') :
              [type,e.button,e.buttons,Math.round(e.clientX/innerWidth*100),Math.round(e.clientY/innerHeight*100)].join('/')
            ));
          }
          __reflexHardware('down', .5, .1, 0);
          __reflexHardware('up', .5, .5, 0);
          __reflexNativeKey('keydown', 'Shift', 'ShiftLeft', {shift:true});
          __reflexHardware('down', .25, .5, 2);
          __reflexHardware('move', .5, .6, 2);
          __reflexHardware('up', 1.1, .9, 2);
          __reflexNativeKey('keyup', 'Shift', 'ShiftLeft', {});
          __reflexHardware('wheel', .5, .5, 0, 12, -19);
          __reflexHardware('down', .5, .5, 0);
          window.dispatchEvent(new Event('blur'));
          __reflexHardware('up', .5, .5, 0);
          return events;
        })()
        """)
        XCTAssertEqual(result as? [String], [
            "keydown/ShiftLeft/true", "pointerdown/2/2/25/50", "pointermove/-1/2/50/60",
            "pointerup/2/0/100/75", "keyup/ShiftLeft/false", "wheel/12/-19",
            "pointerdown/0/1/50/50", "pointerup/0/0/50/50"
        ])
    }
}
