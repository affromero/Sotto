import SwiftUI
import UIKit

/// Keep the artwork out of the text layout, including in narrow iPad windows.
struct CourseCover: View {
    @Environment(\.sottoLayout) private var layout
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let lesson: SottoCourseClassSummary?
    let title: String
    let icon: String
    let generating: Bool
    let action: () -> Void

    static let artwork = NSDataAsset(name: "CourseFlight").flatMap { UIImage(data: $0.data) }
    private let sky = Color(red: 0.19, green: 0.25, blue: 0.67)

    private var showArt: Bool { !dynamicTypeSize.isAccessibilitySize && Self.artwork != nil }

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 5) {
                    if let lesson {
                        Text("Class \(lesson.order) · \(lesson.lesson.level)")
                            .font(.subheadline.weight(.medium))
                    }
                    Text(lesson?.lesson.title ?? "Your next class")
                        .font(.system(layout == .compact ? .title2 : .title, design: .serif, weight: .semibold))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .foregroundStyle(.white)
                Label(title, systemImage: icon)
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
                    .foregroundStyle(sky)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .frame(minHeight: 48)
                    .background(.white, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            }
            .multilineTextAlignment(.leading)
            .padding(layout == .compact ? 20 : 24)
            .padding(.trailing, showArt ? (layout == .compact ? 100 : 150) : 0)
            .frame(maxWidth: .infinity, minHeight: layout == .compact ? 164 : 200, alignment: .leading)
            .background(alignment: .bottomTrailing) {
                if showArt, let artwork = Self.artwork {
                    Image(uiImage: artwork)
                        .resizable()
                        .scaledToFit()
                        .overlay {
                            LinearGradient(stops: [
                                .init(color: sky, location: 0),
                                .init(color: sky.opacity(0.88), location: 0.32),
                                .init(color: sky.opacity(0), location: 0.65)
                            ], startPoint: .leading, endPoint: .trailing)
                        }
                        .accessibilityHidden(true)
                }
            }
            .background(sky)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(generating)
        .accessibilityLabel(title)
        .accessibilityValue(lesson.map { "Class \($0.order), \($0.lesson.title)" } ?? "")
    }
}
