import XCTest

final class Mobile: XCTestCase {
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
