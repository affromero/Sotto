import SwiftUI
import UIKit

struct ClassHeroHeader: View {
    @Environment(\.sottoLayout) private var layout
    let classDetail: SottoClassDetail
    let answeredCount: Int
    let questionCount: Int
    let completionProgress: Double
    let completionPercent: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            SottoAdaptiveStack(spacing: layout == .compact ? 14 : 24) {
                VStack(alignment: .leading, spacing: 10) {
                    SottoAdaptiveStack(verticalAlignment: .center, spacing: 8) {
                        Text(classDetail.courseNotesOnly == true ? "Course notes refresher" : "Class \(classDetail.order)")
                        if let level = classDetail.lesson?.level {
                            Text(level)
                        }
                        Text(classDetail.status.capitalized)
                    }
                    .environment(\.sottoLayout, .regular)
                    .font(.caption.bold())
                    .foregroundStyle(SottoTheme.primary)
                    .textCase(.uppercase)
                    .tracking(1.2)
                    .fixedSize(horizontal: false, vertical: true)

                    Text(classDetail.lesson?.title ?? "Sotto class")
                        .font(.system(size: layout == .compact ? 30 : 44, weight: .bold, design: .serif))
                        .foregroundStyle(SottoTheme.ink)
                        .fixedSize(horizontal: false, vertical: true)

                    if let objective = classDetail.lesson?.objective, !objective.isEmpty {
                        Text(objective)
                            .font(.title3)
                            .foregroundStyle(SottoTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                if layout == .regular { Spacer(minLength: 16) }

                ClassProgressDonut(progress: completionProgress, percent: completionPercent)
                    .accessibilityLabel("Class completion \(completionPercent) percent")
            }

            ClassSkillMap(sections: classDetail.sections)

            SottoAdaptiveStack(spacing: 10) {
                ClassMetricPill(
                    icon: "checklist",
                    label: questionCount == 0 ? "No quiz items" : "\(answeredCount) / \(questionCount) answered"
                )
                if let sourceTitle = classDetail.sourceTitle, !sourceTitle.isEmpty {
                    ClassMetricPill(icon: "link", label: sourceTitle)
                }
                ClassMetricPill(
                    icon: "target",
                    label: "Pass gate \(Int(classDetail.passThreshold * 100))%"
                )
            }
        }
        .padding(layout == .compact ? 16 : 26)
        .background(
            LinearGradient(
                colors: [
                    SottoTheme.surface,
                    SottoTheme.primary.opacity(0.07),
                    SottoTheme.introductionTint
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        )
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(SottoTheme.line)
        )
    }
}

struct ClassProgressDonut: View {
    let progress: Double
    let percent: Int

    var body: some View {
        ZStack {
            Circle()
                .stroke(SottoTheme.line, lineWidth: 10)
            Circle()
                .trim(from: 0, to: max(0, min(1, progress)))
                .stroke(
                    SottoTheme.primary,
                    style: StrokeStyle(lineWidth: 10, lineCap: .round)
                )
                .rotationEffect(.degrees(-90))
            VStack(spacing: 2) {
                Text("\(percent)%")
                    .font(.title2.bold())
                    .monospacedDigit()
                    .foregroundStyle(SottoTheme.ink)
                Text("done")
                    .font(.caption.bold())
                    .foregroundStyle(SottoTheme.muted)
            }
        }
        .frame(width: 112, height: 112)
    }
}

struct ClassSkillMap: View {
    @Environment(\.sottoLayout) private var layout
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let sections: [SottoClassSection]

    var body: some View {
        Group {
            if layout == .compact || dynamicTypeSize.isAccessibilitySize {
                adaptiveSkills
            } else {
                ViewThatFits(in: .horizontal) {
                    connectedSkills
                    adaptiveSkills
                }
            }
        }
        .frame(minHeight: 96)
        .padding(14)
        .background(SottoTheme.surface.opacity(0.7))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var adaptiveSkills: some View {
        LazyVGrid(columns: [dynamicTypeSize.isAccessibilitySize
            ? GridItem(.flexible()) : GridItem(.adaptive(minimum: 84))], spacing: 16) {
            ForEach(sections) { section in
                SkillNode(section: section)
            }
        }
    }

    private var connectedSkills: some View {
        ZStack(alignment: .topLeading) {
            SkillConnectorTrack(count: sections.count)
                .frame(height: 44)

            HStack(spacing: 0) {
                ForEach(sections) { section in
                    SkillNode(section: section)
                        .frame(maxWidth: .infinity)
                }
            }
        }
    }
}

private struct SkillConnectorTrack: View {
    let count: Int

    var body: some View {
        GeometryReader { proxy in
            Path { path in
                guard count > 1 else { return }
                let cellWidth = proxy.size.width / CGFloat(count)
                let y: CGFloat = 22
                for index in 0 ..< (count - 1) {
                    let start = cellWidth * CGFloat(index) + cellWidth / 2 + 28
                    let end = cellWidth * CGFloat(index + 1) + cellWidth / 2 - 28
                    guard end > start else { continue }
                    path.move(to: CGPoint(x: start, y: y))
                    path.addLine(to: CGPoint(x: end, y: y))
                }
            }
            .stroke(SottoTheme.line, style: StrokeStyle(lineWidth: 2, lineCap: .round))
        }
    }
}

struct SkillNode: View {
    let section: SottoClassSection

    var body: some View {
        VStack(spacing: 8) {
            ZStack {
                Circle()
                    .fill(classSkillColor(section.skill).opacity(0.16))
                Image(systemName: classSkillIcon(section.skill))
                    .font(.headline)
                    .foregroundStyle(classSkillColor(section.skill))
            }
            .frame(width: 44, height: 44)
            Text(classSkillLabel(section.skill))
                .font(.caption.bold())
                .foregroundStyle(SottoTheme.ink)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Text(sectionStatusLabel(section))
                .font(.caption2)
                .foregroundStyle(SottoTheme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(minWidth: 84)
    }
}

struct ClassMetricPill: View {
    let icon: String
    let label: String

    var body: some View {
        Label(label, systemImage: icon)
            .font(.callout.weight(.semibold))
            .foregroundStyle(SottoTheme.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(SottoTheme.surface.opacity(0.78))
            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(SottoTheme.line))
    }
}

struct TimelineFigure: View {
    @ScaledMetric(relativeTo: .caption) private var markerSize: CGFloat = 34
    let timeline: SottoClassTimeline
    let onSelectionHelp: (String, String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(timeline.title)
                .font(.caption.bold())
                .foregroundStyle(SottoTheme.muted)
                .textCase(.uppercase)

            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(timeline.steps.enumerated()), id: \.offset) { index, step in
                    HStack(alignment: .center, spacing: 10) {
                        Text(String(format: "%02d", index + 1))
                            .font(.caption.bold().monospacedDigit())
                            .foregroundStyle(SottoTheme.onPrimary)
                            .frame(width: markerSize, height: markerSize)
                            .background(SottoTheme.teal)
                            .clipShape(Circle())
                        SelectableLearnerText(
                            step,
                            font: LearnerTextFonts.callout,
                            color: UIColor(SottoTheme.ink),
                            onExamples: onSelectionHelp
                        )
                    }
                }
            }
        }
        .padding(16)
        .background(SottoTheme.teal.opacity(0.09))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(SottoTheme.teal.opacity(0.26))
        )
    }
}

struct ContrastFigure: View {
    @Environment(\.sottoLayout) private var layout
    let contrast: SottoClassContrast
    let onSelectionHelp: (String, String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(contrast.title)
                .font(.caption.bold())
                .foregroundStyle(SottoTheme.muted)
                .textCase(.uppercase)

            SottoAdaptiveStack(spacing: 0) {
                ContrastSide(
                    title: contrast.leftLabel,
                    items: contrast.leftItems,
                    color: SottoTheme.primary,
                    onSelectionHelp: onSelectionHelp
                )
                ContrastSide(
                    title: contrast.rightLabel,
                    items: contrast.rightItems,
                    color: SottoTheme.amber,
                    onSelectionHelp: onSelectionHelp
                )
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(SottoTheme.line)
            )
        }
        .padding(16)
        .background(SottoTheme.paper)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(SottoTheme.line)
        )
    }
}

struct ContrastSide: View {
    let title: String
    let items: [String]
    let color: Color
    let onSelectionHelp: (String, String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.callout.bold())
                .foregroundStyle(SottoTheme.ink)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(items, id: \.self) { item in
                HStack(alignment: .top, spacing: 7) {
                    Circle()
                        .fill(color)
                        .frame(width: 7, height: 7)
                        .padding(.top, 7)
                    SelectableLearnerText(
                        item,
                        font: LearnerTextFonts.caption,
                        color: UIColor(SottoTheme.muted),
                        onExamples: onSelectionHelp
                    )
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(color.opacity(0.1))
    }
}

struct ClassIntroBlock: View {
    @Environment(\.sottoLayout) private var layout
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let intro: SottoClassIntro
    let onSelectionHelp: (String, String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 10) {
                SelectableLearnerText(
                    intro.purpose,
                    font: LearnerTextFonts.title2Bold,
                    color: UIColor(SottoTheme.ink),
                    onExamples: onSelectionHelp
                )

                SelectableLearnerText(
                    intro.about,
                    font: LearnerTextFonts.body,
                    color: UIColor(SottoTheme.muted),
                    onExamples: onSelectionHelp
                )
            }

            if intro.visuals?.timeline != nil || intro.visuals?.contrast != nil {
                SottoAdaptiveStack(spacing: 14) {
                    if let timeline = intro.visuals?.timeline, timeline.steps.count >= 2 {
                        TimelineFigure(timeline: timeline, onSelectionHelp: onSelectionHelp)
                            .frame(maxWidth: .infinity)
                    }
                    if let contrast = intro.visuals?.contrast {
                        ContrastFigure(contrast: contrast, onSelectionHelp: onSelectionHelp)
                            .frame(maxWidth: .infinity)
                    }
                }
            }

            SottoAdaptiveStack(spacing: 18) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Focus")
                        .font(.caption.bold())
                        .foregroundStyle(SottoTheme.muted)
                    ForEach(intro.focus, id: \.self) { item in
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "checkmark.circle")
                                .font(.callout)
                                .foregroundStyle(SottoTheme.ink)
                            SelectableLearnerText(
                                item,
                                font: LearnerTextFonts.callout,
                                color: UIColor(SottoTheme.ink),
                                onExamples: onSelectionHelp
                            )
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if !intro.examples.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Examples")
                            .font(.caption.bold())
                            .foregroundStyle(SottoTheme.muted)
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(alignment: .top, spacing: 12) {
                                ForEach(intro.examples, id: \.target) { example in
                                    VStack(alignment: .leading, spacing: 5) {
                                        SelectableLearnerText(
                                            example.target,
                                            font: LearnerTextFonts.headline,
                                            color: UIColor(SottoTheme.ink),
                                            onExamples: onSelectionHelp
                                        )
                                        SelectableLearnerText(
                                            example.meaning,
                                            font: LearnerTextFonts.callout,
                                            color: UIColor(SottoTheme.muted),
                                            onExamples: onSelectionHelp
                                        )
                                        SelectableLearnerText(
                                            example.note,
                                            font: LearnerTextFonts.caption,
                                            color: UIColor(SottoTheme.muted),
                                            onExamples: onSelectionHelp
                                        )
                                    }
                                    .padding(14)
                                    .frame(width: 280, alignment: .leading)
                                    .background(SottoTheme.paper)
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                                            .stroke(SottoTheme.line)
                                    )
                                }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            let callouts = intro.visuals?.callouts.isEmpty == false
                ? intro.visuals?.callouts ?? []
                : intro.tips.enumerated().map { index, tip in
                    SottoClassCallout(label: "Tip \(index + 1)", text: tip, tone: "blue")
                }

            if !callouts.isEmpty {
                LazyVGrid(
                    columns: Array(
                        repeating: GridItem(.flexible()),
                        count: dynamicTypeSize.isAccessibilitySize ? 1 : layout.gridColumns
                    ),
                    alignment: .leading,
                    spacing: 10
                ) {
                    ForEach(callouts, id: \.text) { callout in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(callout.label)
                                .font(.caption.bold())
                                .foregroundStyle(SottoTheme.ink)
                                .textCase(.uppercase)
                            SelectableLearnerText(
                                callout.text,
                                font: LearnerTextFonts.callout,
                                color: UIColor(SottoTheme.muted),
                                onExamples: onSelectionHelp
                            )
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(calloutToneColor(callout.tone).opacity(0.08))
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(calloutToneColor(callout.tone).opacity(0.36))
                        )
                    }
                }
            }
        }
        .padding(layout == .compact ? 16 : 22)
        .background(SottoTheme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(SottoTheme.line)
        )
    }
}
