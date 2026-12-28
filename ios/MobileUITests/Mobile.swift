import XCTest

final class Mobile: XCTestCase {
  private func keyboardFixture() throws -> XCUIApplication {
    guard let token = ProcessInfo.processInfo.environment["REFLEX_SIM_FIXTURE_TOKEN"], !token.isEmpty else {
      throw XCTSkip("Requires the loopback web fixture on port 19645")
    }
    let app = XCUIApplication()
    app.launchArguments = ["--server-url=http://127.0.0.1:19645", "--server-token=" + token,
                           "--screen=agents", "--e2e-hardware-keyboard"]
    return app
  }

  func testHardwareAgentSearch() throws {
    let app = try keyboardFixture()
    let previous = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = previous }
    XCUIDevice.shared.orientation = .portrait
    app.launch()
    let search = app.textFields["Search agents"]
    let ask = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Ask your agents")).firstMatch
    XCTAssertTrue(search.waitForExistence(timeout: 15))
    XCTAssertEqual(ask.exists, UIDevice.current.userInterfaceIdiom != .pad)
    XCUIDevice.shared.orientation = .landscapeLeft
    if UIDevice.current.userInterfaceIdiom == .pad {
      XCTAssertTrue(search.waitForNonExistence(timeout: 5))
      XCTAssertFalse(ask.exists)
      XCUIDevice.shared.orientation = .portrait
      XCTAssertTrue(search.waitForExistence(timeout: 5))
      XCTAssertFalse(ask.exists)
    } else {
      XCTAssertTrue(search.exists)
      app.launchArguments.append("--posture=unfolded")
      app.launch()
      XCTAssertTrue(app.buttons["+ New / Resume"].waitForExistence(timeout: 15))
      XCTAssertFalse(search.exists)
      XCTAssertFalse(ask.exists)
    }
  }

  func testAccessoryCommandBar() throws {
    let app = try keyboardFixture()
    let previous = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = previous }
    XCUIDevice.shared.orientation = .landscapeLeft
    app.launch()
    let settings = app.buttons["Settings"].firstMatch
    XCTAssertTrue(settings.waitForExistence(timeout: 15))
    settings.tap()
    let option = app.buttons["Option twice"]
    XCTAssertTrue(option.waitForExistence(timeout: 8))
    let field = app.webViews.textViews.matching(NSPredicate(format: "label CONTAINS %@", "Search sessions or ask")).firstMatch
    app.buttons["⌘K"].tap()
    app.typeKey("k", modifierFlags: .command)
    XCTAssertTrue(field.waitForExistence(timeout: 10))
    app.typeKey("r", modifierFlags: [])
    XCTAssertEqual(field.value as? String, "r")
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = "palette"
    shot.lifetime = .keepAlways
    add(shot)
    app.buttons["Close command palette"].firstMatch.tap()
    XCTAssertTrue(field.waitForNonExistence(timeout: 5))
    app.buttons["⌘⇧P"].tap()
    app.typeKey("p", modifierFlags: [.command, .shift])
    XCTAssertTrue(field.waitForExistence(timeout: 10))
    app.typeKey("w", modifierFlags: [])
    XCTAssertEqual(field.value as? String, "w", "Reopening must start with a clean, focused query")
    app.buttons["Close command palette"].firstMatch.tap()
    XCTAssertTrue(field.waitForNonExistence(timeout: 5))
    option.tap()
    app.terminate()
    app.launchArguments.append("--e2e-palette")
    app.launch()
    XCTAssertTrue(field.waitForExistence(timeout: 15))
    app.typeKey("m", modifierFlags: [])
    XCTAssertEqual(field.value as? String, "m")
    app.typeText("\n")
    XCTAssertTrue(field.waitForNonExistence(timeout: 5))
  }

  private func fixtureInput() async throws -> String {
    let token = try XCTUnwrap(ProcessInfo.processInfo.environment["REFLEX_SIM_FIXTURE_TOKEN"])
    var request = URLRequest(url: URL(string: "http://127.0.0.1:19645/api/fixture-input")!)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    let (data, _) = try await URLSession.shared.data(for: request)
    return try XCTUnwrap(JSONDecoder().decode([String: String].self, from: data)["input"])
  }

  @MainActor
  func testTerminalKeyboardAfterPalette() async throws {
    let app = try keyboardFixture()
    let initial = try await fixtureInput()
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    XCUIDevice.shared.orientation = .landscapeLeft
    app.launchArguments += ["-paletteShortcut", "commandK", "--open-terminal"]
    app.launch()
    let options = app.webViews.buttons["Terminal options"].firstMatch
    XCTAssertTrue(options.waitForExistence(timeout: 15))
    // Use the fixture's terminal WebSocket log to check the typed sequence
    // across initial focus, palette dismissal, direct touch and reselection.
    app.typeKey("x", modifierFlags: [])
    // The simulator's special .return key doesn't synthesize the modifier.
    app.typeKey("\n", modifierFlags: .shift)
    app.typeKey("a", modifierFlags: [])
    let first = try await fixtureInput()
    XCTAssertEqual(first, String((initial + "x\na").suffix(4096)))
    app.typeKey("k", modifierFlags: .command)
    let close = app.buttons["Close command palette"].firstMatch
    XCTAssertTrue(close.waitForExistence(timeout: 10))
    close.tap()
    XCTAssertTrue(close.waitForNonExistence(timeout: 5))
    XCTAssertTrue(options.waitForExistence(timeout: 5))
    app.typeKey("y", modifierFlags: [])
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.72, dy: 0.48)).tap()
    app.typeKey("z", modifierFlags: [])
    if UIDevice.current.userInterfaceIdiom == .pad {
      let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Review mobile layout")).firstMatch
      XCTAssertTrue(row.waitForExistence(timeout: 5))
      row.tap()
      app.typeKey("v", modifierFlags: [])
      for (tab, key) in [("profiles", "p"), ("settings", "s")] {
        app.buttons["tab-" + tab].firstMatch.tap()
        XCTAssertTrue(options.waitForNonExistence(timeout: 5))
        app.buttons["tab-agents"].firstMatch.tap()
        XCTAssertTrue(options.waitForExistence(timeout: 5))
        app.typeKey(XCUIKeyboardKey(rawValue: key), modifierFlags: [])
      }
    }
    let received = try await fixtureInput()
    let expected = UIDevice.current.userInterfaceIdiom == .pad ? "x\nayzvps" : "x\nayz"
    XCTAssertEqual(received, String((initial + expected).suffix(4096)))
  }

  func testFeedHardwareKeyboard() throws {
    let app = try keyboardFixture()
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    XCUIDevice.shared.orientation = .landscapeLeft
    app.launch()
    let feed = app.buttons["tab-feed"]
    XCTAssertTrue(feed.waitForExistence(timeout: 15))
    feed.tap()
    let first = app.webViews.staticTexts["1/2"].firstMatch
    let second = app.webViews.staticTexts["2/2"].firstMatch
    XCTAssertTrue(first.waitForExistence(timeout: 12))
    app.typeKey(.downArrow, modifierFlags: [])
    XCTAssertTrue(second.waitForExistence(timeout: 5))
    app.typeKey(.upArrow, modifierFlags: [])
    XCTAssertTrue(first.waitForExistence(timeout: 5))
    let web = app.webViews.firstMatch
    if UIDevice.current.userInterfaceIdiom == .pad {
      XCTAssertEqual(web.frame.width, app.frame.width, accuracy: 1)
    }
    func slide(_ path: String) -> XCUIElement {
      web.buttons.matching(NSPredicate(format: "label CONTAINS %@", path)).firstMatch
    }
    app.typeKey(.rightArrow, modifierFlags: [])
    XCTAssertTrue(slide("slide.png").waitForExistence(timeout: 5))
    app.typeKey(.leftArrow, modifierFlags: [])
    XCTAssertTrue(slide("preview.png").waitForExistence(timeout: 5))
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = "feed-hardware"
    shot.lifetime = .keepAlways
    add(shot)
    let field = web.textFields.firstMatch
    field.tap()
    app.typeKey("a", modifierFlags: .command)
    app.typeKey("j", modifierFlags: [])
    app.typeKey(.leftArrow, modifierFlags: [])
    app.typeKey("m", modifierFlags: [])
    // iPadOS can capitalize the first character as it enters the editor.
    XCTAssertEqual((field.value as? String)?.lowercased(), "mj")
    XCTAssertTrue(first.exists)
  }

  func testSharedWorkspace() throws {
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "--demo-posture=portrait"]
    app.launch()
    let create = app.buttons["+ New / Resume"]
    XCTAssertTrue(create.waitForExistence(timeout: 15))
    create.tap()
    XCTAssertTrue(app.navigationBars["Start or Resume"].waitForExistence(timeout: 5))
    app.terminate()

    app.launchArguments = ["--demo", "--demo-posture=portrait", "--demo-screen=settings"]
    app.launch()
    let routing = app.switches["Use images for routing"]
    XCTAssertTrue(routing.waitForExistence(timeout: 10))
    let initial = routing.value as? String
    routing.tap()
    let changed = expectation(for: NSPredicate(format: "value == %@", initial == "1" ? "0" : "1"), evaluatedWith: routing)
    wait(for: [changed], timeout: 5)
    routing.tap()
  }

  func testMatchViewerResolution() throws {
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "--demo-posture=portrait", "--demo-screen=settings"]
    app.launch()
    let resize = app.switches["Match Viewer Resolution"]
    XCTAssertTrue(resize.waitForExistence(timeout: 12))
    for _ in 0..<5 where !resize.isHittable { app.swipeUp() }
    let initiallyOn = resize.value as? String == "1"
    resize.tap()
    let changed = expectation(for: NSPredicate(format: "value == %@", initiallyOn ? "0" : "1"), evaluatedWith: resize)
    wait(for: [changed], timeout: 5)
    app.buttons["Desktops"].tap()
    let desktopResize = app.buttons["Match Viewer Resolution"]
    XCTAssertTrue(desktopResize.waitForExistence(timeout: 6))
    XCTAssertEqual(desktopResize.value as? String, initiallyOn ? "Off" : "On")
  }

  func testSharedProfiles() throws {
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "--demo-screen=profiles", "--demo-posture=portrait"]
    app.launch()
    XCTAssertTrue(app.staticTexts["claude[tom]"].waitForExistence(timeout: 12))
    app.buttons["Refresh"].tap()
    XCTAssertTrue(app.staticTexts["codex[work]"].exists)
  }

  func testDuoKeepsNavigationOnRight() throws {
    let app = XCUIApplication()
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    XCUIDevice.shared.orientation = .landscapeLeft
    app.launchArguments = ["--demo", "--demo-posture=unfolded", "--demo-screen=settings"]
    app.launch()
    let agents = app.buttons["Agents"].firstMatch
    let settings = app.buttons["Settings"].firstMatch
    XCTAssertTrue(settings.waitForExistence(timeout: 12))
    XCTAssertTrue(agents.exists)
    XCTAssertGreaterThan(settings.frame.minX, app.frame.midX)
    XCTAssertEqual(agents.frame.midX, settings.frame.midX, accuracy: 1)
    XCTAssertLessThan(agents.frame.maxY, settings.frame.minY)
    XCTAssertTrue(app.buttons["Tokyo Night"].exists)
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = "duo-settings"
    shot.lifetime = .keepAlways
    add(shot)
  }

  func testTabletAgentSplit() throws {
    guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("Tablet only") }
    let app = XCUIApplication()
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    XCUIDevice.shared.orientation = .landscapeLeft
    app.launchArguments = ["--demo"]
    app.launch()
    let search = app.textFields["Search agents"]
    let keyboard = app.buttons["Show KeyDeck"]
    XCTAssertTrue(search.waitForExistence(timeout: 15))
    XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
    XCTAssertLessThan(search.frame.maxX, keyboard.frame.minX)
    keyboard.tap()
    XCTAssertTrue(app.buttons["Hide KeyDeck"].waitForExistence(timeout: 5))
    XCTAssertTrue(search.exists)
  }

  func testWorkspaceEdges() throws {
    guard let token = ProcessInfo.processInfo.environment["REFLEX_SIM_FIXTURE_TOKEN"], !token.isEmpty else {
      throw XCTSkip("Requires the loopback web fixture on port 19645")
    }
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    let app = XCUIApplication()
    app.launchArguments = ["--server-url=http://127.0.0.1:19645", "--server-token=" + token,
                           "--screen=agents", "--e2e-software-keyboard"]
    func capture(_ name: String) {
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = name
      shot.lifetime = .keepAlways
      add(shot)
    }
    let tablet = UIDevice.current.userInterfaceIdiom == .pad
    let orientations: [UIDeviceOrientation] = tablet ? [.portrait, .landscapeLeft] : [.portrait]
    for orientation in orientations {
      XCUIDevice.shared.orientation = orientation
      app.launch()
      let feed = app.buttons["Feed"].firstMatch
      XCTAssertTrue(feed.waitForExistence(timeout: 15))
      let web = app.webViews.firstMatch
      let name = orientation.isPortrait ? "portrait" : "landscape"
      if orientation.isLandscape {
        XCTAssertTrue(web.waitForExistence(timeout: 10))
        sleep(2)
        XCTAssertEqual(web.frame.maxY, app.frame.maxY - 8, accuracy: 1)
        XCTAssertEqual(web.frame.maxX, app.frame.maxX - 8, accuracy: 1)
        XCTAssertGreaterThanOrEqual(app.buttons["Agents"].firstMatch.frame.minX, 12)
        XCTAssertGreaterThanOrEqual(web.frame.minX - app.buttons["Settings"].firstMatch.frame.maxX, 12)
      }
      XCTAssertGreaterThanOrEqual(feed.frame.height, 44)
      let bottom = app.frame.maxY - (orientation.isLandscape ? 18 : 6)
      let tabWidth = feed.frame.width
      XCTAssertEqual(feed.frame.maxY, bottom, accuracy: 1)
      XCTAssertTrue(feed.isHittable)
      capture("workspace-" + name)
      feed.tap()
      XCTAssertTrue(app.buttons["Comments"].firstMatch.waitForExistence(timeout: 15))
      XCTContext.runActivity(named: "Feed geometry \(web.frame) in \(app.frame)") { _ in
        XCTAssertEqual(web.frame.maxY, app.frame.maxY, accuracy: 1)
        capture("feed-" + name)
      }
      app.buttons["Back"].firstMatch.tap()
      let desktops = app.buttons["Desktops"].firstMatch
      XCTAssertTrue(desktops.waitForExistence(timeout: 10))
      desktops.tap()
      XCTAssertTrue(app.buttons["Refresh Macs"].firstMatch.waitForExistence(timeout: 10))
      XCTAssertEqual(desktops.frame.midX, app.frame.midX, accuracy: 2)
      XCTAssertEqual(desktops.frame.maxY, bottom, accuracy: 1)
      XCTAssertEqual(desktops.frame.width, tabWidth, accuracy: 1)
      capture("desktops-" + name)
      app.buttons["Agents"].firstMatch.tap()
      let ask = app.textViews.matching(NSPredicate(format: "label BEGINSWITH %@", "Ask your agents")).firstMatch
      XCTAssertTrue(ask.waitForExistence(timeout: 10))
      ask.tap()
      let keyboard = app.keyboards.firstMatch
      if keyboard.waitForExistence(timeout: 3) {
        XCTAssertLessThanOrEqual(ask.frame.maxY, keyboard.frame.minY)
        capture("keyboard-" + name)
      }
      app.terminate()
    }
    XCUIDevice.shared.orientation = .portrait
    app.launchArguments.append("--open-terminal")
    app.launch()
    let terminal = app.webViews.firstMatch
    XCTAssertTrue(terminal.waitForExistence(timeout: 15))
    XCTAssertEqual(terminal.frame.maxY, app.frame.maxY, accuracy: 1)
    sleep(1)
    capture("terminal-portrait")
  }

  func testTabletFeedRotation() throws {
    guard UIDevice.current.userInterfaceIdiom == .pad,
          let token = ProcessInfo.processInfo.environment["REFLEX_SIM_FIXTURE_TOKEN"], !token.isEmpty else {
      throw XCTSkip("Requires an iPad and the loopback web fixture on port 19645")
    }
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    let app = XCUIApplication()
    XCUIDevice.shared.orientation = .portrait
    app.launchArguments = ["--server-url=http://127.0.0.1:19645", "--server-token=" + token, "--screen=feed"]
    app.launch()
    let send = app.buttons["Send reply"].firstMatch
    let field = app.webViews.textFields.firstMatch
    XCTAssertTrue(send.waitForExistence(timeout: 15))
    for orientation in [UIDeviceOrientation.landscapeLeft, .portrait] {
      XCUIDevice.shared.orientation = orientation
      let name = orientation.isPortrait ? "portrait" : "landscape"
      let atBottom = NSPredicate { object, _ in
        guard let button = object as? XCUIElement else { return false }
        return button.isHittable && abs(button.frame.maxY - app.frame.maxY) < 24
      }
      wait(for: [expectation(for: atBottom, evaluatedWith: send)], timeout: 5)
      XCTAssertFalse(app.buttons["Feed"].exists)
      field.tap()
      let keyboard = app.keyboards.firstMatch
      if keyboard.waitForExistence(timeout: 4) {
        XCTAssertLessThanOrEqual(field.frame.maxY, keyboard.frame.minY)
      }
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = "feed-keyboard-" + name
      shot.lifetime = .keepAlways
      add(shot)
      // The iPad keyboard's collapse key leaves the field focused with a
      // floating shortcuts bar. Tap the reel to end editing completely.
      app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.26)).tap()
      XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
      wait(for: [expectation(for: atBottom, evaluatedWith: send)], timeout: 5)
      let restored = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      restored.name = "feed-restored-" + name
      restored.lifetime = .keepAlways
      add(restored)
    }
  }

  func testDarkTabTransitions() throws {
    let app = try keyboardFixture()
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    XCUIDevice.shared.orientation = UIDevice.current.userInterfaceIdiom == .pad ? .landscapeLeft : .portrait
    app.launchArguments += ["-reflex.appearance", "dark"]
    app.launch()
    let agents = app.buttons["+ New / Resume"]
    XCTAssertTrue(agents.waitForExistence(timeout: 15))
    let center = app.buttons["tab-desktops"].firstMatch
    XCTAssertTrue(center.waitForExistence(timeout: 5))
    let originalFrame = center.frame
    var previous = agents
    for (label, content) in [
      ("Settings", app.switches["Use images for routing"]),
      ("Profiles", app.buttons["Refresh"]),
      ("Desktops", app.buttons["Refresh Macs"]),
      ("Agents", agents),
      ("Feed", app.buttons["Comments"]),
      ("Back", agents),
      ("Profiles", app.buttons["Refresh"]),
      ("Feed", app.buttons["Comments"]),
      ("Back", app.buttons["Refresh"]),
    ] {
      let action = app.buttons[label].firstMatch
      XCTAssertTrue(action.waitForExistence(timeout: 8))
      action.tap()
      XCTAssertTrue(content.firstMatch.waitForExistence(timeout: 10))
      XCTAssertTrue(previous.waitForNonExistence(timeout: 3), "Inactive content remained accessible after \(label)")
      previous = content.firstMatch
      if label == "Feed" {
        XCTAssertFalse(app.buttons["tab-agents"].exists)
      } else {
        XCTAssertTrue(app.buttons["tab-agents"].firstMatch.isHittable)
        if UIDevice.current.userInterfaceIdiom == .pad {
          let left = label == "Agents" || (label == "Back" && agents.exists)
          XCTAssertEqual(center.frame.width, originalFrame.width, accuracy: 1)
          XCTAssertEqual(center.frame.midX, left ? originalFrame.midX : app.frame.midX, accuracy: 1)
          if label == "Settings" {
            let last = app.switches["Match Viewer Resolution"].firstMatch
            for _ in 0..<6 where !last.isHittable || last.frame.maxY >= center.frame.minY { app.swipeUp() }
            XCTAssertTrue(last.isHittable)
            XCTAssertLessThan(last.frame.maxY, center.frame.minY)
            previous = last
          }
          let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
          shot.name = "menu-" + label
          shot.lifetime = .keepAlways
          add(shot)
        }
      }
    }
    if UIDevice.current.userInterfaceIdiom == .pad {
      app.buttons["tab-settings"].firstMatch.tap()
      let last = app.switches["Match Viewer Resolution"].firstMatch
      XCTAssertTrue(last.waitForExistence(timeout: 5))
      XCTAssertTrue(last.isHittable, "Returning to a preloaded page must preserve scroll position")
      XCTAssertLessThan(last.frame.maxY, center.frame.minY)
    }
  }

  func testPairedWebSurfaces() throws {
    guard let token = ProcessInfo.processInfo.environment["REFLEX_SIM_FIXTURE_TOKEN"], !token.isEmpty else {
      throw XCTSkip("Requires the loopback web fixture on port 19645")
    }
    let app = XCUIApplication()
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    let tablet = UIDevice.current.userInterfaceIdiom == .pad
    XCUIDevice.shared.orientation = tablet ? .landscapeLeft : .portrait
    app.launchArguments = ["--server-url=http://127.0.0.1:19645", "--server-token=" + token, "--screen=agents"]
    app.launch()
    func capture(_ name: String) {
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = name
      shot.lifetime = .keepAlways
      add(shot)
    }
    let create = app.buttons["+ New / Resume"]
    XCTAssertTrue(create.waitForExistence(timeout: 15))
    if tablet {
      XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 10))
      sleep(2)
      let settings = app.buttons["Settings"].firstMatch
      XCTAssertTrue(settings.waitForExistence(timeout: 5))
      XCTAssertLessThanOrEqual(settings.frame.maxX, app.webViews.firstMatch.frame.minX)
      XCTAssertGreaterThan(settings.frame.minY, app.frame.maxY - 108)
      capture("split")
    }
    create.tap()
    let resume = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Resume Recent")).firstMatch
    XCTAssertTrue(resume.waitForExistence(timeout: 10))
    if !tablet {
      XCTAssertEqual(app.webViews.firstMatch.frame.maxY, app.frame.maxY, accuracy: 1)
    }
    capture("new")
    app.buttons["Close"].firstMatch.tap()
    XCTAssertTrue(resume.waitForNonExistence(timeout: 5))
    let feed = app.buttons["Feed"].firstMatch
    XCTAssertTrue(feed.waitForExistence(timeout: 10))
    feed.tap()
    let comments = app.buttons["Comments"].firstMatch
    XCTAssertTrue(comments.waitForExistence(timeout: 15))
    XCTAssertFalse(feed.exists)
    capture("feed")
    comments.tap()
    let close = app.buttons["Close comments"].firstMatch
    XCTAssertTrue(close.waitForExistence(timeout: 5))
    capture("comments")
    close.tap()
    let back = app.buttons["Back"].firstMatch
    XCTAssertTrue(back.waitForExistence(timeout: 5))
    back.tap()
    XCTAssertTrue(create.waitForExistence(timeout: 10))
    app.buttons["Desktops"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Refresh Macs"].firstMatch.waitForExistence(timeout: 15))
    capture("desktops")
    let stream = app.buttons["Stream"].firstMatch
    XCTAssertTrue(stream.waitForExistence(timeout: 8))
    stream.tap()
    let closeStream = app.buttons["Close stream"].firstMatch
    XCTAssertTrue(closeStream.waitForExistence(timeout: 15))
    XCTAssertFalse(feed.exists)
    // WebKit may also expose an empty, window-sized accessibility container.
    // Measure the innermost web view containing the stream controls.
    let viewers = app.webViews.containing(.button, identifier: "Close stream")
    guard let viewer = viewers.allElementsBoundByIndex.last else {
      return XCTFail("Missing stream viewer")
    }
    let fillsWindow = NSPredicate { object, _ in
      guard let web = object as? XCUIElement else { return false }
      return abs(web.frame.height - app.frame.height) < 2
    }
    func toggleFullscreen(_ action: String) {
      app.buttons["Displays"].firstMatch.tap()
      let toggle = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Toggle Fullscreen")).firstMatch
      XCTAssertTrue(toggle.waitForExistence(timeout: 5))
      capture("stream-" + action)
      toggle.tap()
    }
    wait(for: [expectation(for: fillsWindow, evaluatedWith: viewer)], timeout: 5)
    capture("stream")
    toggleFullscreen("exit")
    wait(for: [expectation(for: NSCompoundPredicate(notPredicateWithSubpredicate: fillsWindow), evaluatedWith: viewer)], timeout: 5)
    XCTAssertEqual(viewer.frame.maxY, app.frame.maxY, accuracy: 1)
    XCTAssertFalse(feed.exists)
    toggleFullscreen("enter")
    wait(for: [expectation(for: fillsWindow, evaluatedWith: viewer)], timeout: 5)
    closeStream.tap()
    XCTAssertTrue(feed.waitForExistence(timeout: 8))
  }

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
          XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 10))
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
    let tablet = UIDevice.current.userInterfaceIdiom == .pad
    let original = XCUIDevice.shared.orientation
    defer { XCUIDevice.shared.orientation = original }
    XCUIDevice.shared.orientation = tablet ? .landscapeLeft : .portrait
    let app = XCUIApplication()
    app.launchArguments = ["--demo", "--demo-screen=profiles"]
    app.launch()
    let feed = app.buttons["Feed"].firstMatch
    XCTAssertTrue(feed.waitForExistence(timeout: 12))
    feed.tap()
    XCTAssertTrue(app.staticTexts["1/4"].waitForExistence(timeout: 8))
    XCTAssertFalse(feed.exists)
    XCTAssertFalse(app.buttons["Settings"].exists)
    XCTAssertFalse(app.textFields["Search agents"].exists)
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
    if tablet {
      XCTAssertGreaterThan(close.frame.midX, app.frame.midX)
    } else {
      app.buttons["Expand comments"].tap()
      XCTAssertTrue(app.buttons["Collapse comments"].waitForExistence(timeout: 4))
      app.buttons["Collapse comments"].tap()
    }
    close.tap()
    XCTAssertTrue(close.waitForNonExistence(timeout: 4))
    let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.74))
    start.press(forDuration: 0.08, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.14)))
    XCTAssertTrue(app.staticTexts["2/4"].waitForExistence(timeout: 5))
    let authors = app.buttons.matching(identifier: "Open agent terminal").allElementsBoundByIndex
    try XCTUnwrap(authors.first(where: { $0.isHittable })).tap()
    let back = app.buttons["Back to feed"]
    XCTAssertTrue(back.waitForExistence(timeout: 6))
    back.tap()
    XCTAssertTrue(app.staticTexts["2/4"].waitForExistence(timeout: 5))
    app.buttons["Back from feed"].tap()
    XCTAssertTrue(feed.waitForExistence(timeout: 4))
    XCTAssertTrue(app.staticTexts["claude[tom]"].waitForExistence(timeout: 8))
    feed.tap()
    XCTAssertTrue(app.staticTexts["2/4"].waitForExistence(timeout: 5))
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
