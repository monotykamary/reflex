import Foundation

public enum FeedTimestamp {
    /// Millisecond timestamp of when the post was originally sent.
    /// Falls back to `updatedAt` when `at` is missing/zero.
    public static func sentMs(for post: FeedPostInfo) -> Int {
        post.at > 0 ? post.at : post.updatedAt
    }

    /// Compact relative age (e.g. `now`, `45s`, `12m`, `3h`, `2d`).
    public static func relative(_ tsMs: Int, nowMs: Int) -> String {
        let s = max(0, (nowMs - tsMs) / 1000)
        if s < 5 { return "now" }
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m" }
        if s < 86400 { return "\(s / 3600)h" }
        return "\(s / 86400)d"
    }

    /// Local date + hour:minute (e.g. `Dec 31 at 11:21 PM` or `31 Dec at 23:21`),
    /// adding the year when it differs from `nowMs`.
    public static func sentDateTime(
        _ tsMs: Int,
        nowMs: Int,
        calendar: Calendar = .autoupdatingCurrent,
        locale: Locale = .autoupdatingCurrent,
        timeZone: TimeZone = .autoupdatingCurrent
    ) -> String {
        var cal = calendar
        cal.timeZone = timeZone
        let date = Date(timeIntervalSince1970: Double(tsMs) / 1000)
        let nowDate = Date(timeIntervalSince1970: Double(nowMs) / 1000)
        let sameYear = cal.component(.year, from: date) == cal.component(.year, from: nowDate)
        var style = Date.FormatStyle(locale: locale, calendar: cal, timeZone: timeZone)
            .month(.abbreviated)
            .day()
            .hour()
            .minute()
        if !sameYear {
            style = style.year()
        }
        return date.formatted(style)
    }

    /// Full date + hour:minute (always includes year) for hover tooltips and accessibility.
    public static func fullDateTime(
        _ tsMs: Int,
        calendar: Calendar = .autoupdatingCurrent,
        locale: Locale = .autoupdatingCurrent,
        timeZone: TimeZone = .autoupdatingCurrent
    ) -> String {
        var cal = calendar
        cal.timeZone = timeZone
        let date = Date(timeIntervalSince1970: Double(tsMs) / 1000)
        let style = Date.FormatStyle(locale: locale, calendar: cal, timeZone: timeZone)
            .year()
            .month(.abbreviated)
            .day()
            .hour()
            .minute()
        return date.formatted(style)
    }

    /// Combined inline timestamp: `<relative> · <date and hour:minute>`.
    public static func postLabel(
        _ tsMs: Int,
        nowMs: Int,
        calendar: Calendar = .autoupdatingCurrent,
        locale: Locale = .autoupdatingCurrent,
        timeZone: TimeZone = .autoupdatingCurrent
    ) -> String {
        let rel = relative(tsMs, nowMs: nowMs)
        guard tsMs > 0 else { return rel }
        return "\(rel) · \(sentDateTime(tsMs, nowMs: nowMs, calendar: calendar, locale: locale, timeZone: timeZone))"
    }
}
