// Only govern automatic hiding. Full screen, explicit dismissal, and focus
// handling are independent. Keeping a choice visible must never capture keys.
enum PermissionRail {
    static func shouldHide(pinned: Bool, menu: Bool, elapsed: Bool, permission: @autoclosure () -> Bool) -> Bool {
        elapsed && !pinned && !menu && !permission()
    }
}
