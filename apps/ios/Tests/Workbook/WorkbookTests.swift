import PDFKit
import PencilKit
import XCTest
import Vision

@testable import Sotto

@MainActor
final class WorkbookTests: XCTestCase {
    func testClassExportConcealsUnansweredExplanationsUntilSubmission() throws {
        func detail(submitted: Bool) throws -> SottoClassDetail {
            let payload = """
            {"id":"class","courseId":"course","status":"IN_PROGRESS","order":1,
             "passThreshold":0.7,"submitted":\(submitted),"sections":[{
               "id":"section","skill":"GRAMMAR","status":"READY","attempt":1,
               "questions":[
                 {"id":"q1","order":1,"question":"Question one","options":["First","Second"],"explanation":"Explanation one"},
                 {"id":"q2","order":2,"question":"Question two","options":["Third","Fourth"],"explanation":"Explanation two"}
               ],"prompts":[],"writingPrompts":[]
             }]}
            """
            return try JSONDecoder().decode(SottoClassDetail.self, from: Data(payload.utf8))
        }
        let draft = try ClassPDFExporter.export(classDetail: detail(submitted: false), answers: ["q1": 0, "q2": 99])
        defer { try? FileManager.default.removeItem(at: draft) }
        let draftText = try XCTUnwrap(PDFDocument(url: draft)?.string)
        XCTAssertTrue(draftText.contains("Explanation one"))
        XCTAssertFalse(draftText.contains("Explanation two"))
        let submitted = try ClassPDFExporter.export(classDetail: detail(submitted: true), answers: [:])
        defer { try? FileManager.default.removeItem(at: submitted) }
        XCTAssertTrue(try XCTUnwrap(PDFDocument(url: submitted)?.string).contains("Explanation two"))
    }

    func testExerciseSnapshotPreservesPrintedContextOutsideTheLearnersInk() throws {
        for style: UIUserInterfaceStyle in [.light, .dark] {
            try withAppearance(style) { try assertExerciseSnapshotPreservesPrintedContext() }
        }
    }

    private func assertExerciseSnapshotPreservesPrintedContext() throws {
        let paper = try PencilExercisePaper(prompt: "Choose the past tense", passage: "Yesterday I visited Berlin.", options: ["visited", "visits"])
        XCTAssertGreaterThan(paper.size.height, 600)
        let marked = try paper.answerImage(drawing: drawing())
        let plain = try paper.answerImage(drawing: PKDrawing())
        XCTAssertNotEqual(marked, plain)
        let bytes = try XCTUnwrap(Data(base64Encoded: String(marked.split(separator: ",").last!)))
        let image = try XCTUnwrap(UIImage(data: bytes))
        XCTAssertEqual(image.size, paper.size)
        let text = try recognizedText(image)
        XCTAssertTrue(text.lowercased().contains("berlin"), text)
        XCTAssertTrue(text.lowercased().contains("visited"), text)
    }

    func testLongExerciseKeepsItsEntirePassageAndInkOnTheSamePaper() throws {
        let short = try PencilExercisePaper(prompt: "Choose", passage: nil, options: ["A", "B"])
        let long = try PencilExercisePaper(prompt: "Choose", passage: String(repeating: "Read this sentence carefully. ", count: 80), options: ["A", "B"])
        XCTAssertGreaterThan(long.size.height, short.size.height)
        XCTAssertNotEqual(short.digest, long.digest)
    }

    func testWorkbookPencilScrollPolicyRemovesOnlyPencilAndRestoresTouchTypes() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 800, height: 1000))
        let scrollView = UIScrollView(frame: window.bounds)
        window.addSubview(scrollView)
        let pan = scrollView.panGestureRecognizer
        let pencil = NSNumber(value: UITouch.TouchType.pencil.rawValue)
        let direct = NSNumber(value: UITouch.TouchType.direct.rawValue)
        let initialTypes = pan.allowedTouchTypes
        XCTAssertTrue(initialTypes.contains(pencil))
        XCTAssertTrue(initialTypes.contains(direct))

        let marker = WorkbookPencilScrollPolicy.Marker()
        scrollView.addSubview(marker)
        XCTAssertEqual(pan.allowedTouchTypes, initialTypes)

        marker.enabled = true
        XCTAssertFalse(pan.allowedTouchTypes.contains(pencil))
        XCTAssertTrue(pan.allowedTouchTypes.contains(direct))

        marker.enabled = false
        XCTAssertEqual(pan.allowedTouchTypes, initialTypes)

        marker.enabled = true
        XCTAssertFalse(pan.allowedTouchTypes.contains(pencil))
        marker.removeFromSuperview()
        XCTAssertEqual(pan.allowedTouchTypes, initialTypes)
    }

    private func recognizedText(_ image: UIImage) throws -> String {
        let request = VNRecognizeTextRequest()
        try VNImageRequestHandler(cgImage: XCTUnwrap(image.cgImage)).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
    }

    func testWorkbookInkReopensAndStaysWithinItsDocument() throws {
        let directory = temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let pdf = makePDF()
        let store = WorkbookAnnotationStore(directory: directory)
        store.load(pdfData: pdf, documentID: "first")
        store.record(drawing: drawing(), canvasSize: CGSize(width: 200, height: 300), forPageAt: 0)
        let reopened = WorkbookAnnotationStore(directory: directory)
        reopened.load(pdfData: pdf, documentID: "first")
        XCTAssertEqual(reopened.drawing(forPageAt: 0).strokes.count, 1)
        reopened.load(pdfData: pdf, documentID: "second")
        XCTAssertTrue(reopened.drawing(forPageAt: 0).strokes.isEmpty)
        reopened.load(pdfData: pdf, documentID: "first")
        reopened.record(drawing: PKDrawing(), canvasSize: CGSize(width: 200, height: 300), forPageAt: 0)
        let erased = WorkbookAnnotationStore(directory: directory)
        erased.load(pdfData: pdf, documentID: "first")
        XCTAssertTrue(erased.drawing(forPageAt: 0).strokes.isEmpty)
    }

    func testCorruptPageInkIsPreservedWhenNewNotesAreMade() throws {
        let directory = temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let pdf = makePDF()
        let store = WorkbookAnnotationStore(directory: directory)
        store.load(pdfData: pdf, documentID: "document")
        store.record(drawing: drawing(), canvasSize: CGSize(width: 200, height: 300), forPageAt: 0)
        let file = directory.appendingPathComponent("document.json")
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        var pages = try XCTUnwrap(object["pages"] as? [[String: Any]])
        pages[0]["drawingData"] = Data("corrupt drawing".utf8).base64EncodedString()
        object["pages"] = pages
        let corrupted = try JSONSerialization.data(withJSONObject: object)
        try corrupted.write(to: file)
        let reopened = WorkbookAnnotationStore(directory: directory)
        reopened.load(pdfData: pdf, documentID: "document")
        XCTAssertNotNil(reopened.saveError)
        reopened.record(drawing: drawing(), canvasSize: CGSize(width: 200, height: 300), forPageAt: 0)
        XCTAssertEqual(try Data(contentsOf: file), corrupted)
        let export = try reopened.exportAnnotatedPDF(title: "Recovered notes")
        defer { try? FileManager.default.removeItem(at: export) }
        XCTAssertNotNil(PDFDocument(url: export))
    }

    func testExportPreservesRotatedPageSizeAndVisibleInk() throws {
        for style: UIUserInterfaceStyle in [.light, .dark] {
            try withAppearance(style) { try assertExportPreservesRotatedPageSizeAndVisibleInk() }
        }
    }

    private func assertExportPreservesRotatedPageSizeAndVisibleInk() throws {
        let directory = temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let source = try XCTUnwrap(PDFDocument(data: makePDF()))
        source.page(at: 0)?.rotation = 90
        let store = WorkbookAnnotationStore(directory: directory)
        store.load(pdfData: try XCTUnwrap(source.dataRepresentation()), documentID: "rotated")
        let plainURL = try store.exportAnnotatedPDF(title: "Plain")
        defer { try? FileManager.default.removeItem(at: plainURL) }
        store.record(drawing: drawing(), canvasSize: CGSize(width: 300, height: 200), forPageAt: 0)
        let inkURL = try store.exportAnnotatedPDF(title: "Ink")
        defer { try? FileManager.default.removeItem(at: inkURL) }
        XCTAssertTrue(plainURL.isFileURL, "Export shares a local PDF without requiring Safari authentication.")
        XCTAssertTrue(inkURL.isFileURL, "Annotated exports must also be shareable without server credentials.")
        let plain = try XCTUnwrap(PDFDocument(url: plainURL)?.page(at: 0))
        let ink = try XCTUnwrap(PDFDocument(url: inkURL)?.page(at: 0))
        XCTAssertEqual(ink.bounds(for: .mediaBox).size, CGSize(width: 300, height: 200))
        XCTAssertTrue(ink.string?.contains("Write here") == true)
        let size = CGSize(width: 300, height: 200)
        XCTAssertNotEqual(plain.thumbnail(of: size, for: .mediaBox).pngData(), ink.thumbnail(of: size, for: .mediaBox).pngData())
    }

    private func withAppearance(_ style: UIUserInterfaceStyle, _ action: () throws -> Void) throws {
        var result: Result<Void, Error>?
        UITraitCollection(userInterfaceStyle: style).performAsCurrent {
            result = Result { try action() }
        }
        try XCTUnwrap(result).get()
    }

    private func temporaryDirectory() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }

    private func makePDF() -> Data {
        let bounds = CGRect(x: 0, y: 0, width: 200, height: 300)
        return UIGraphicsPDFRenderer(bounds: bounds).pdfData { context in
            context.beginPage()
            UIColor.white.setFill()
            context.fill(bounds)
            ("Write here" as NSString).draw(at: CGPoint(x: 15, y: 15), withAttributes: [.font: UIFont.systemFont(ofSize: 15)])
        }
    }

    private func drawing() -> PKDrawing {
        let points = [CGPoint(x: 40, y: 80), CGPoint(x: 150, y: 120)].enumerated().map { index, point in
            PKStrokePoint(location: point, timeOffset: Double(index), size: CGSize(width: 8, height: 8), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        return PKDrawing(strokes: [PKStroke(ink: PKInk(.pen, color: .red), path: PKStrokePath(controlPoints: points, creationDate: Date()))])
    }
}
