import XCTest

@testable import Sotto

final class PairingTests: XCTestCase {
    @MainActor
    func testAnOrdinaryFailureIsDisplayedWithoutCrashing() {
        let model = SottoAppModel()
        model.report(SottoAPIError.message("Server unavailable"))
        XCTAssertTrue(model.errorMessage?.contains("unavailable") == true)
    }

    @MainActor
    func testCancellationDoesNotReplaceTheVisibleError() {
        let model = SottoAppModel()
        model.errorMessage = "Existing failure"
        model.report(CancellationError())
        XCTAssertEqual(model.errorMessage, "Existing failure")
    }
    func testTypedBareHostBecomesHTTPS() throws {
        let url = try XCTUnwrap(SottoAppModel.serverURL(fromTyped: " sotto.afromero.co "))
        XCTAssertEqual(url.absoluteString, "https://sotto.afromero.co")
        XCTAssertTrue(SottoServerURLPolicy.isSupported(url))
    }

    func testTypedAddressKeepsSchemeAndPort() throws {
        let url = try XCTUnwrap(SottoAppModel.serverURL(fromTyped: "http://192.168.1.20:3000/settings"))
        XCTAssertEqual(url.absoluteString, "http://192.168.1.20:3000")
        XCTAssertTrue(SottoServerURLPolicy.isSupported(url))
    }

    func testTypedGarbageIsRejected() {
        XCTAssertNil(SottoAppModel.serverURL(fromTyped: ""))
        XCTAssertNil(SottoAppModel.serverURL(fromTyped: "   "))
        XCTAssertNil(SottoAppModel.serverURL(fromTyped: "two words"))
    }

    func testPlainHTTPOnAPublicHostIsNotPairable() throws {
        let url = try XCTUnwrap(SottoAppModel.serverURL(fromTyped: "http://sotto.afromero.co"))
        XCTAssertFalse(SottoServerURLPolicy.isSupported(url))
    }

    func testWrongPasswordIsNamedRatherThanShownAsAStatusCode() {
        let message = SottoAppModel.pairingFailureMessage(
            for: SottoAPIError.message("Wrong password"),
            host: "sotto.afromero.co",
            sentPassword: true
        )
        XCTAssertEqual(message, "That password did not open sotto.afromero.co.")
    }

    func testMissingPasswordAsksForTheAccessPassword() {
        let message = SottoAppModel.pairingFailureMessage(
            for: SottoAPIError.message("Unauthorized"),
            host: "sotto.afromero.co",
            sentPassword: false
        )
        XCTAssertTrue(message.contains("access password"), message)
    }

    func testProfileSelectionFailurePreservesTheServerExplanation() {
        let message = SottoAppModel.pairingFailureMessage(
            for: SottoAPIError.message("Choose a household profile first"),
            host: "sotto.afromero.co",
            sentPassword: true
        )
        XCTAssertEqual(message, "Choose a household profile first")
    }

    func testScannedPairingLinkKeepsServerAndToken() throws {
        let payload = try XCTUnwrap(PairingPayload(scannedValue: "https://sotto.afromero.co/connect?token=abc123"))
        XCTAssertEqual(payload.serverURL.absoluteString, "https://sotto.afromero.co")
        XCTAssertEqual(payload.token, "abc123")
    }

    func testScannedPlainServerURLIsNotAPairingLink() {
        XCTAssertNil(PairingPayload(scannedValue: "https://sotto.afromero.co"))
    }

    func testLocalNetworkProhibitedErrorNormalizesToActionableSettingsGuidance() throws {
        let url = try XCTUnwrap(URL(string: "http://192.168.4.23:3000/api/v1/health"))
        let error = makeLocalNetworkProhibitedError(url: url)

        let normalized = SottoAPIError.normalizedTransportError(error, for: url)
        guard let apiError = normalized as? SottoAPIError else {
            return XCTFail("Expected SottoAPIError, got \(normalized)")
        }
        XCTAssertEqual(apiError, .localNetworkDenied(host: "192.168.4.23"))
        let description = try XCTUnwrap(apiError.errorDescription)
        XCTAssertTrue(description.contains("192.168.4.23"), description)
        XCTAssertTrue(description.contains("Settings > Privacy & Security > Local Network"), description)
    }

    func testGeneralOfflineErrorOnLocalHostDoesNotClaimLocalNetworkPermissionDenied() throws {
        let url = try XCTUnwrap(URL(string: "http://192.168.4.23:3000/api/v1/health"))
        let underlying = NSError(
            domain: kCFErrorDomainCFNetwork as String,
            code: NSURLErrorNotConnectedToInternet,
            userInfo: [
                "_NSURLErrorNWPathKey": "unsatisfied (No network route)",
                "_kCFStreamErrorDomainKey": 1,
                "_kCFStreamErrorCodeKey": 50,
            ]
        )
        let offline = NSError(
            domain: NSURLErrorDomain,
            code: NSURLErrorNotConnectedToInternet,
            userInfo: [
                NSLocalizedDescriptionKey: "The Internet connection appears to be offline.",
                NSUnderlyingErrorKey: underlying,
                NSURLErrorFailingURLErrorKey: url,
            ]
        )

        let normalized = SottoAPIError.normalizedTransportError(offline, for: url)
        XCTAssertFalse(normalized is SottoAPIError)
        XCTAssertFalse(SottoAPIError.isLocalNetworkDenied(offline))
        XCTAssertEqual((normalized as NSError).code, NSURLErrorNotConnectedToInternet)
    }

    func testRemoteHostOfflineErrorRemainsOrdinaryOfflineError() throws {
        let url = try XCTUnwrap(URL(string: "https://sotto.example.com/api/v1/health"))
        let offline = URLError(.notConnectedToInternet)

        let normalized = SottoAPIError.normalizedTransportError(offline, for: url)
        XCTAssertFalse(normalized is SottoAPIError)
        XCTAssertEqual((normalized as? URLError)?.code, .notConnectedToInternet)
    }

    func testCancellationErrorsPassThroughTransportNormalizationUnchanged() throws {
        let url = try XCTUnwrap(URL(string: "http://192.168.4.23:3000/api/v1/health"))
        XCTAssertTrue(SottoAPIError.normalizedTransportError(CancellationError(), for: url) is CancellationError)
        let urlCancelled = SottoAPIError.normalizedTransportError(URLError(.cancelled), for: url)
        XCTAssertEqual((urlCancelled as? URLError)?.code, .cancelled)
    }

    func testPairingFailureMessageFormatsLocalNetworkDeniedError() throws {
        let url = try XCTUnwrap(URL(string: "http://192.168.4.23:3000/api/v1/access/household"))
        let raw = makeLocalNetworkProhibitedError(url: url)

        let rawMessage = SottoAppModel.pairingFailureMessage(
            for: raw,
            host: "192.168.4.23",
            sentPassword: true
        )
        XCTAssertTrue(rawMessage.contains("Settings > Privacy & Security > Local Network"), rawMessage)
        XCTAssertTrue(rawMessage.contains("192.168.4.23"), rawMessage)

        let normalizedMessage = SottoAppModel.pairingFailureMessage(
            for: SottoAPIError.localNetworkDenied(host: "sotto.local"),
            host: "sotto.local",
            sentPassword: false
        )
        XCTAssertTrue(normalizedMessage.contains("Settings > Privacy & Security > Local Network"), normalizedMessage)
        XCTAssertTrue(normalizedMessage.contains("sotto.local"), normalizedMessage)
    }

    func testAPIClientNormalizesLocalNetworkDeniedTransportFailure() async throws {
        let url = try XCTUnwrap(URL(string: "http://192.168.4.23:3000"))
        let expected = makeLocalNetworkProhibitedError(url: url.appending(path: "/api/v1/health"))
        LocalNetworkStubProtocol.setStubError(expected)

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [LocalNetworkStubProtocol.self]
        let session = URLSession(configuration: config)
        defer {
            session.invalidateAndCancel()
            LocalNetworkStubProtocol.setStubError(nil)
        }
        let client = SottoAPIClient(serverURL: url, apiKey: "token", session: session)

        do {
            _ = try await client.fetchHealth()
            XCTFail("Expected localNetworkDenied error")
        } catch let SottoAPIError.localNetworkDenied(host) {
            XCTAssertEqual(host, "192.168.4.23")
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    @MainActor
    func testAppModelTracksAndClearsLocalNetworkDeniedState() {
        let model = SottoAppModel()
        XCTAssertFalse(model.isLocalNetworkDeniedError)

        model.report(SottoAPIError.localNetworkDenied(host: "192.168.4.23"))
        XCTAssertTrue(model.isLocalNetworkDeniedError)
        XCTAssertTrue(model.errorMessage?.contains("192.168.4.23") == true)

        model.report(CancellationError())
        XCTAssertTrue(model.isLocalNetworkDeniedError)

        model.report(SottoAPIError.message("Ordinary failure"))
        XCTAssertFalse(model.isLocalNetworkDeniedError)
        XCTAssertEqual(model.errorMessage, "Ordinary failure")

        model.report(SottoAPIError.localNetworkDenied(host: "sotto.local"))
        XCTAssertTrue(model.isLocalNetworkDeniedError)

        model.clearError()
        XCTAssertNil(model.errorMessage)
        XCTAssertFalse(model.isLocalNetworkDeniedError)

        model.report(SottoAPIError.localNetworkDenied(host: "sotto.local"))
        XCTAssertTrue(model.isLocalNetworkDeniedError)
        model.errorMessage = "Enter a profile name."
        XCTAssertFalse(model.isLocalNetworkDeniedError)
    }

    @MainActor
    func testPrepareServerPairingMarksLocalNetworkDeniedErrorForSettingsRecovery() async throws {
        let url = try XCTUnwrap(URL(string: "http://192.168.4.23:3000/api/v1/access/open-household"))
        LocalNetworkStubProtocol.setStubError(makeLocalNetworkProhibitedError(url: url))

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [LocalNetworkStubProtocol.self]
        let session = URLSession(configuration: config)
        defer {
            session.invalidateAndCancel()
            LocalNetworkStubProtocol.setStubError(nil)
        }

        let model = SottoAppModel(session: session)
        let pairing = await model.prepareServerPairing(urlText: "http://192.168.4.23:3000", password: "")
        XCTAssertNil(pairing)
        XCTAssertTrue(model.isLocalNetworkDeniedError)
        XCTAssertTrue(model.errorMessage?.contains("Settings > Privacy & Security > Local Network") == true)

        _ = await model.prepareServerPairing(urlText: "not valid url", password: "")
        XCTAssertFalse(model.isLocalNetworkDeniedError)
    }

    @MainActor
    func testCourseRefreshTracksAndClearsLocalNetworkDeniedState() async throws {
        let serverURL = try XCTUnwrap(URL(string: "http://192.168.4.23:3000"))
        LocalNetworkStubProtocol.setStubError(
            makeLocalNetworkProhibitedError(url: serverURL.appending(path: "/api/v1/courses"))
        )

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [LocalNetworkStubProtocol.self]
        let session = URLSession(configuration: config)
        defer {
            session.invalidateAndCancel()
            LocalNetworkStubProtocol.setStubError(nil)
        }

        let credentials = SottoCredentials(
            serverURL: serverURL,
            apiKey: "token",
            user: SottoUser(id: "u1", name: "Ada", email: nil, image: nil, role: "USER"),
            selectedProfile: SottoProfile(
                id: "p1",
                name: "Ada",
                avatarUrl: "",
                isOwner: true,
                role: "USER",
                courseCount: nil,
                primaryCourse: nil,
                isActive: true
            )
        )
        let model = SottoAppModel(credentials: credentials, session: session)
        await model.loadCourses(showLoading: false)

        XCTAssertTrue(model.isCourseRefreshLocalNetworkDenied)
        XCTAssertTrue(model.courseRefreshError?.contains("Settings > Privacy & Security > Local Network") == true)
        XCTAssertNil(model.errorMessage)
        XCTAssertFalse(model.isLocalNetworkDeniedError)

        model.courseRefreshError = nil
        XCTAssertFalse(model.isCourseRefreshLocalNetworkDenied)
    }

    @MainActor
    func testPlayCoordinatorTracksAndClearsLocalNetworkDeniedState() {
        let model = SottoAppModel()
        let coordinator = model.play
        XCTAssertFalse(coordinator.isLocalNetworkDeniedError)

        coordinator.report(SottoAPIError.localNetworkDenied(host: "192.168.4.23"))
        XCTAssertTrue(coordinator.isLocalNetworkDeniedError)
        XCTAssertTrue(coordinator.error?.contains("Settings > Privacy & Security > Local Network") == true)

        coordinator.report(SottoAPIError.message("Room closed"))
        XCTAssertFalse(coordinator.isLocalNetworkDeniedError)

        coordinator.report(SottoAPIError.localNetworkDenied(host: "192.168.4.23"))
        XCTAssertTrue(coordinator.isLocalNetworkDeniedError)
        coordinator.error = nil
        XCTAssertFalse(coordinator.isLocalNetworkDeniedError)
    }

    private func makeLocalNetworkProhibitedError(url: URL) -> NSError {
        let underlying = NSError(
            domain: kCFErrorDomainCFNetwork as String,
            code: NSURLErrorNotConnectedToInternet,
            userInfo: [
                "_NSURLErrorNWPathKey": "unsatisfied (Local network prohibited), interface: en0[802.11], ipv4, uses wifi, LQM: good",
                "_kCFStreamErrorDomainKey": 1,
                "_kCFStreamErrorCodeKey": 50,
            ]
        )
        return NSError(
            domain: NSURLErrorDomain,
            code: NSURLErrorNotConnectedToInternet,
            userInfo: [
                NSLocalizedDescriptionKey: "The Internet connection appears to be offline.",
                NSUnderlyingErrorKey: underlying,
                NSURLErrorFailingURLErrorKey: url,
                NSURLErrorFailingURLStringErrorKey: url.absoluteString,
                "_kCFStreamErrorDomainKey": 1,
                "_kCFStreamErrorCodeKey": 50,
            ]
        )
    }
}

private final class LocalNetworkStubProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private nonisolated(unsafe) static var storage: Error?

    static func setStubError(_ error: Error?) {
        lock.withLock { storage = error }
    }

    private static func currentStubError() -> Error {
        lock.withLock { storage } ?? URLError(.notConnectedToInternet)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        client?.urlProtocol(self, didFailWithError: Self.currentStubError())
    }

    override func stopLoading() {}
}
