import SwiftUI

/// A rolling week, with the full year available on demand.
struct ActivityHeatmapView: View {
    @EnvironmentObject private var model: SottoAppModel
    @Environment(\.sottoLayout) private var layout
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var activity: SottoActivity?
    @State private var showingYear = false

    private var cell: CGFloat { layout == .compact ? 10 : 13 }

    var body: some View {
        if let activity, !activity.days.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { heading(activity) }
                    VStack(alignment: .leading, spacing: 4) { heading(activity) }
                }
                week(activity)
                DisclosureGroup(isExpanded: $showingYear) {
                    if showingYear { grid(activity) }
                } label: {
                    Label("Past year", systemImage: "calendar")
                        .font(.callout.weight(.medium))
                        .frame(minHeight: 44)
                }
                .tint(SottoTheme.primary)
            }
            .padding(.horizontal, 18)
            .padding(.top, 18)
            .padding(.bottom, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(SottoTheme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        } else {
            Color.clear
                .frame(height: 0)
                .task { await load() }
        }
    }

    @ViewBuilder private func heading(_ activity: SottoActivity) -> some View {
        Text("Last 7 days")
            .font(.headline)
            .foregroundStyle(SottoTheme.ink)
            .accessibilityAddTraits(.isHeader)
        if activity.longestStreak > 0 {
            Label(streakLabel(activity), systemImage: "flame.fill")
                .font(.subheadline)
                .foregroundStyle(SottoTheme.amber)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }

    private func week(_ activity: SottoActivity) -> some View {
        let days = Self.recentDays(endingOn: activity.todayIso)
        let names = Calendar(identifier: .gregorian).veryShortStandaloneWeekdaySymbols
        let stack = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 4))
        return stack {
            ForEach(days, id: \.iso) { day in
                let completed = activity.total(on: day.iso) > 0
                if dynamicTypeSize.isAccessibilitySize {
                    Label(day.iso, systemImage: completed ? "checkmark.circle.fill" : "circle")
                        .foregroundStyle(completed ? SottoTheme.teal : SottoTheme.muted)
                        .accessibilityLabel(accessibilityLabel(for: day.iso, in: activity))
                } else {
                    VStack(spacing: 6) {
                        Text(names[day.weekday]).font(.subheadline.weight(.medium))
                            .foregroundStyle(SottoTheme.muted)
                        Image(systemName: completed ? "checkmark.circle.fill" : "circle")
                            .font(.title2)
                            .foregroundStyle(completed ? SottoTheme.teal : SottoTheme.line)
                    }
                    .frame(maxWidth: .infinity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(accessibilityLabel(for: day.iso, in: activity))
                }
            }
        }
    }

    private func streakLabel(_ activity: SottoActivity) -> String {
        if activity.currentStreak > 0 {
            return "\(activity.currentStreak) day streak · best \(activity.longestStreak)"
        }
        return activity.longestStreak > 0 ? "Best streak \(activity.longestStreak) days" : ""
    }

    private func grid(_ activity: SottoActivity) -> some View {
        let days = Self.calendarDays(endingOn: activity.todayIso, weeks: 53)
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 3) {
                ForEach(Array(days.enumerated()), id: \.offset) { _, week in
                    VStack(spacing: 3) {
                        ForEach(week, id: \.self) { day in
                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                .fill(color(for: day, in: activity))
                                .frame(width: cell, height: cell)
                                .opacity(day > activity.todayIso ? 0 : 1)
                                .accessibilityHidden(day > activity.todayIso)
                                .accessibilityLabel(accessibilityLabel(for: day, in: activity))
                        }
                    }
                }
            }
            .padding(.vertical, 2)
            .flipsForRightToLeftLayoutDirection(false)
        }
        .defaultScrollAnchor(.trailing)
    }

    private func color(for day: String, in activity: SottoActivity) -> Color {
        guard let category = activity.dominantCategory(on: day) else {
            return SottoTheme.line.opacity(0.5)
        }
        let count = activity.total(on: day)
        // Three tiers is as much as a cell this size can carry.
        let intensity = count >= 4 ? 1.0 : (count >= 2 ? 0.7 : 0.42)
        return categoryColor(category).opacity(intensity)
    }

    private func categoryColor(_ category: String) -> Color {
        switch category {
        case "class": return SottoTheme.primary
        case "exam": return Color(red: 0.72, green: 0.39, blue: 0.18)
        case "speaking": return Color(red: 0.24, green: 0.55, blue: 0.42)
        case "writing": return Color(red: 0.45, green: 0.35, blue: 0.66)
        case "listening": return Color(red: 0.20, green: 0.48, blue: 0.62)
        case "reading": return Color(red: 0.55, green: 0.44, blue: 0.20)
        case "vocab": return Color(red: 0.62, green: 0.28, blue: 0.44)
        default: return SottoTheme.primary
        }
    }

    private func accessibilityLabel(for day: String, in activity: SottoActivity) -> String {
        let count = activity.total(on: day)
        if count == 0 { return "\(day): nothing" }
        let category = activity.dominantCategory(on: day) ?? "study"
        return "\(day): \(count) \(category)"
    }

    nonisolated static func recentDays(endingOn today: String) -> [(iso: String, weekday: Int)] {
        let days = calendarDays(endingOn: today, weeks: 2).flatMap { week in
            week.enumerated().map { (iso: $0.element, weekday: $0.offset) }
        }
        return Array(days.filter { $0.iso <= today }.suffix(7))
    }

    /// Week columns ending on today, each running Sunday to Saturday, matching
    /// the web grid. Days are plain ISO strings because the server already
    /// bucketed them in the learner's timezone; re-deriving dates on the device
    /// would risk disagreeing with it.
    nonisolated private static func calendarDays(endingOn todayIso: String, weeks: Int) -> [[String]] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt

        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"

        guard let today = formatter.date(from: todayIso) else { return [] }

        let weekday = calendar.component(.weekday, from: today) - 1
        guard
            let lastColumnStart = calendar.date(byAdding: .day, value: -weekday, to: today),
            let firstDay = calendar.date(byAdding: .day, value: -7 * (weeks - 1), to: lastColumnStart)
        else { return [] }

        return (0..<weeks).map { week in
            (0..<7).compactMap { offset in
                calendar.date(byAdding: .day, value: week * 7 + offset, to: firstDay)
                    .map(formatter.string(from:))
            }
        }
    }

    private func load() async {
        activity = try? await model.fetchActivity()
    }
}
