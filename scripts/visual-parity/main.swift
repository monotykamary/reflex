import UIKit
import WebKit

class Host: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    let v = WKWebView(frame: view.bounds)
    v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    v.scrollView.contentInsetAdjustmentBehavior = .never
    view.addSubview(v)
    let name = CommandLine.arguments.last!
    let hash = ["feed", "comments"].contains(name) ? "#feed" : ""
    v.load(URLRequest(url: URL(string: "http://127.0.0.1:17992/?t=demo&view=" + name + hash)!))
  }
}
class Delegate: UIResponder, UIApplicationDelegate {
  func application(
    _ app: UIApplication, configurationForConnecting session: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let c = UISceneConfiguration(name: nil, sessionRole: session.role)
    c.delegateClass = Scene.self
    return c
  }
}
class Scene: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions
  ) {
    window = UIWindow(windowScene: scene as! UIWindowScene)
    window!.rootViewController = Host()
    window!.makeKeyAndVisible()
  }
}
UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(Delegate.self))
