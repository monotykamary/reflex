import XCTest

final class Mobile: XCTestCase {
  func testVisualParity() throws {
    guard ProcessInfo.processInfo.environment["REFLEX_PARITY"] == "1" else {
      throw XCTSkip("Requires the loopback fixture and Reference app")
    }
    XCUIDevice.shared.orientation = .portrait
    func capture(_ name: String) {
      sleep(2)
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = name
      shot.lifetime = .keepAlways
      add(shot)
    }
    let app = XCUIApplication()
    let web = XCUIApplication(bundleIdentifier: "dev.reflex.reference")
    for screen in ["agents", "feed", "terminal"] {
      web.launchArguments = [screen]
      web.launch()
      XCTAssertTrue(web.webViews.firstMatch.waitForExistence(timeout: 10))
      capture("web-" + screen)
      if screen == "feed" {
        web.launchArguments = ["comments"]
        web.launch()
        capture("web-comments")
      }
      web.terminate()
      app.launchArguments = ["--server-url=http://127.0.0.1:17992", "--server-token=parity", "--screen=" + screen, "--posture=portrait"]
      app.launch()
      if screen == "feed" {
        let comments = app.buttons["Comments"].firstMatch
        XCTAssertTrue(comments.waitForExistence(timeout: 10))
        capture("ios-feed")
        comments.tap()
        let close = app.buttons["Close comments"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        capture("ios-comments")
        // The web sheet extends to both edges, including in portrait on iPad mini.
        XCTAssertLessThan(app.frame.maxX - close.frame.maxX, 24)
        let initialTop = close.frame.minY
        // The empty text thread covers the lower 74% of the viewport.
        XCTAssertEqual(close.frame.midY, app.frame.height * 0.26 + 35, accuracy: 12)
        XCTAssertGreaterThan(app.buttons["Send comment"].frame.midY, app.frame.height - 86)
        let expand = app.buttons["Expand comments"]
        XCTAssertTrue(expand.waitForExistence(timeout: 3))
        expand.tap()
        let collapse = app.buttons["Collapse comments"]
        XCTAssertTrue(collapse.waitForExistence(timeout: 3))
        XCTAssertLessThan(close.frame.minY, initialTop - 40)
        collapse.tap()
        XCTAssertTrue(expand.waitForExistence(timeout: 3))
        close.tap()
        XCTAssertTrue(comments.waitForExistence(timeout: 3))
      } else {
        if screen == "terminal" {
          XCTAssertTrue(app.buttons["Show KeyDeck"].waitForExistence(timeout: 10))
          XCTAssertFalse(app.keyboards.firstMatch.exists)
        } else {
          XCTAssertTrue(app.buttons["Feed"].firstMatch.waitForExistence(timeout: 5))
        }
        capture("ios-" + screen)
      }
      app.terminate()
    }
  }

  func testTabletControls() throws {
    guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("Tablet only") }
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "--demo-screen=desktop"]
    app.launch()
    let controls = app.buttons["Controls layout"]
    XCTAssertTrue(controls.waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["Camera passthrough"].exists)
    XCTAssertTrue(app.buttons["Microphone passthrough"].exists)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).tap()
    app.typeKey("q", modifierFlags: [])
    app.typeKey("k", modifierFlags: [])
    let typed = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", "qk")).firstMatch
    XCTAssertTrue(typed.waitForExistence(timeout: 3))
    XCTAssertFalse(app.keyboards.firstMatch.exists)
    controls.tap()
    app.buttons["Trackpad"].firstMatch.tap()
    let hide = app.buttons["Hide trackpad"]
    XCTAssertTrue(hide.waitForExistence(timeout: 4))
    hide.tap()
    XCTAssertTrue(controls.waitForExistence(timeout: 4))
    app.buttons["Toggle Reflex KeyDeck"].tap()
    let toggle = app.buttons.matching(NSPredicate(format: "label IN %@", ["Toggle Trackpad", "Switch to trackpad"])).firstMatch
    XCTAssertTrue(toggle.waitForExistence(timeout: 4))
    XCTAssertTrue(app.buttons["Voice typing"].waitForExistence(timeout: 4))
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    XCUIDevice.shared.orientation = .landscapeLeft
    let dismiss = app.buttons["Hide Keyboard"]
    XCTAssertTrue(dismiss.waitForExistence(timeout: 5))
    dismiss.tap()
    XCTAssertTrue(controls.waitForExistence(timeout: 5))
    app.buttons["Toggle Reflex KeyDeck"].tap()
    XCTAssertTrue(toggle.waitForExistence(timeout: 5))
    toggle.tap()
    XCTAssertTrue(hide.waitForExistence(timeout: 5))
    hide.tap()
    XCTAssertTrue(controls.waitForExistence(timeout: 5))
  }

  func testFeed() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("Phone only") }
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "--demo-screen=feed", "--demo-posture=portrait"]
    app.launch()
    XCTAssertTrue(app.staticTexts["1/4"].waitForExistence(timeout: 8))
    let prompt = app.staticTexts["Allow remote Xcode Simulator test run?"]
    XCTAssertFalse(prompt.exists)
    app.buttons["Needs you · 1"].tap()
    XCTAssertTrue(prompt.waitForExistence(timeout: 4))
    app.buttons["Back to feed"].tap()
    XCTAssertTrue(prompt.waitForNonExistence(timeout: 4))
    XCTAssertTrue(app.buttons["Needs you · 1"].exists)
    XCTAssertTrue(app.staticTexts["1/4"].waitForExistence(timeout: 4))
    app.buttons["Comments"].firstMatch.tap()
    let close = app.buttons["Close comments"]
    XCTAssertTrue(close.waitForExistence(timeout: 4))

    XCTAssertTrue(app.buttons["Attach image"].firstMatch.exists)
    close.tap()
    app.buttons["Back from feed"].tap()
    XCTAssertTrue(app.buttons["Feed"].firstMatch.waitForExistence(timeout: 4))
  }

  func testTerminalKeyboard() throws {
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "--demo-screen=terminal", "--demo-posture=portrait"]
    app.launch()
    let show = app.buttons["Show KeyDeck"]
    XCTAssertTrue(show.waitForExistence(timeout: 8))
    XCTAssertFalse(app.keyboards.firstMatch.exists)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
    XCTAssertTrue(show.exists)
    show.tap()
    let hide = app.buttons["Hide KeyDeck"]
    XCTAssertTrue(hide.waitForExistence(timeout: 4))
    hide.tap()
    XCTAssertTrue(show.waitForExistence(timeout: 4))
    show.tap()
    XCTAssertTrue(hide.waitForExistence(timeout: 4))
  }
  func testControls() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw XCTSkip("Phone only") }
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "--demo-screen=desktop", "--demo-posture=portrait"]
    app.launch()
    let enter = app.buttons["Fullscreen"]
    XCTAssertTrue(enter.waitForExistence(timeout: 8))
    enter.tap()
    let exit = app.buttons["Exit fullscreen"]
    XCTAssertTrue(exit.waitForExistence(timeout: 3))
    XCTAssertTrue(app.buttons["Microphone passthrough"].exists)
    XCTAssertTrue(app.buttons["Voice typing"].exists)
    let handle = app.buttons["Collapse hotbar"]
    let start = handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    start.press(forDuration: 0.15, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 65)))
    let expand = app.buttons["Expand desktop hotbar"]
    XCTAssertTrue(expand.waitForExistence(timeout: 3))
    expand.tap()
    exit.tap()
    XCTAssertTrue(enter.waitForExistence(timeout: 3))
  }
}
