import Foundation

enum SottoAPIError: LocalizedError, Equatable {
    case message(String)
    case http(Int, String)
    case classRecordingRejected(String)
    case localNetworkDenied(host: String)

    var errorDescription: String? {
        switch self {
        case let .message(value), let .http(_, value), let .classRecordingRejected(value):
            value
        case let .localNetworkDenied(host):
            "Sotto cannot reach \(host) because Local Network access is turned off. Allow Local Network access for Sotto in Settings > Privacy & Security > Local Network, then try again."
        }
    }

    static func normalizedTransportError(_ error: Error, for url: URL) -> Error {
        if error is CancellationError || (error as? URLError)?.code == .cancelled {
            return error
        }
        if error is SottoAPIError || error is PlaySafetyFailure {
            return error
        }
        guard isLocalNetworkDenied(error) else {
            return error
        }
        let host = failingURL(from: error)?.host(percentEncoded: false)
            ?? url.host(percentEncoded: false)
            ?? "your local server"
        return SottoAPIError.localNetworkDenied(host: host)
    }

    static func isLocalNetworkDenied(_ error: Error) -> Bool {
        if case .localNetworkDenied = error as? SottoAPIError {
            return true
        }
        for node in errorChain(from: error as NSError) {
            if let pathDescription = node.userInfo["_NSURLErrorNWPathKey"].map({ String(describing: $0) }),
               containsLocalNetworkDenial(pathDescription) {
                return true
            }
            if node.domain == NSURLErrorDomain,
               node.code == NSURLErrorNotConnectedToInternet,
               containsLocalNetworkDenial(node.localizedDescription) {
                return true
            }
        }
        return false
    }

    private static func containsLocalNetworkDenial(_ text: String) -> Bool {
        text.localizedCaseInsensitiveContains("local network prohibited")
            || text.localizedCaseInsensitiveContains("local network denied")
    }

    private static func failingURL(from error: Error) -> URL? {
        for node in errorChain(from: error as NSError) {
            if let url = node.userInfo[NSURLErrorFailingURLErrorKey] as? URL {
                return url
            }
            if let value = node.userInfo[NSURLErrorFailingURLStringErrorKey] as? String,
               let url = URL(string: value) {
                return url
            }
        }
        return nil
    }

    private static func errorChain(from root: NSError) -> [NSError] {
        var result: [NSError] = []
        var stack: [NSError] = [root]
        var seen: Set<ObjectIdentifier> = []
        while let current = stack.popLast(), result.count < 8 {
            let identity = ObjectIdentifier(current)
            guard seen.insert(identity).inserted else { continue }
            result.append(current)
            if let underlying = current.userInfo[NSUnderlyingErrorKey] as? NSError {
                stack.append(underlying)
            }
            if let multiple = current.userInfo[NSMultipleUnderlyingErrorsKey] as? [NSError] {
                stack.append(contentsOf: multiple)
            }
        }
        return result
    }
}

extension SottoAPIClient {
    func performData(
        _ request: URLRequest,
        delegate: URLSessionTaskDelegate
    ) async throws -> (Data, URLResponse) {
        do {
            return try await session.data(for: request, delegate: delegate)
        } catch {
            throw SottoAPIError.normalizedTransportError(error, for: request.url ?? serverURL)
        }
    }

    func performDownload(
        _ request: URLRequest,
        delegate: URLSessionTaskDelegate
    ) async throws -> (URL, URLResponse) {
        do {
            return try await session.download(for: request, delegate: delegate)
        } catch {
            throw SottoAPIError.normalizedTransportError(error, for: request.url ?? serverURL)
        }
    }

    func performUpload(
        _ request: URLRequest,
        fromFile fileURL: URL,
        delegate: URLSessionTaskDelegate
    ) async throws -> (Data, URLResponse) {
        do {
            return try await session.upload(for: request, fromFile: fileURL, delegate: delegate)
        } catch {
            throw SottoAPIError.normalizedTransportError(error, for: request.url ?? serverURL)
        }
    }
}
