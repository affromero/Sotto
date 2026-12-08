import AVFoundation
import SwiftUI
import UIKit

struct PairingView: View {
    @EnvironmentObject private var model: SottoAppModel
    @Environment(\.openURL) private var openURL
    @ScaledMetric(relativeTo: .callout) private var minimumScannerHeight: CGFloat = 420
    @State private var manualCode = ""
    @State private var serverAddress = ""
    @State private var accessPassword = ""
    @State private var householdPairing: HouseholdPairing?

    var body: some View {
        GeometryReader { proxy in
            if proxy.size.width < 700 {
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        pairingHeader(isCompact: true)
                        serverPairingForm
                        manualPairingForm

                        scannerPanel
                            .frame(height: max(min(max(proxy.size.width * 1.12, 320), 480), minimumScannerHeight))
                    }
                    .padding(.horizontal, 22)
                    .padding(.top, 42)
                    .padding(.bottom, 24)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                HStack(spacing: 0) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 24) {
                            pairingHeader(isCompact: false)
                            serverPairingForm
                            manualPairingForm
                        }
                        .padding(48)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(width: max(360, proxy.size.width * 0.36) + 96)

                    ScrollView {
                        scannerPanel
                            .frame(height: max(minimumScannerHeight, proxy.size.height - 84))
                            .padding(.trailing, 42)
                            .padding(.vertical, 42)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .sheet(item: $householdPairing) { household in
            NavigationStack {
                List {
                    Section("Choose the learner for this device") {
                        ForEach(household.profiles) { profile in
                            Button {
                                Task {
                                    await model.completeServerPairing(household, profileID: profile.id)
                                    if model.isPaired { householdPairing = nil }
                                }
                            } label: {
                                Label(profile.name, systemImage: "person.crop.circle")
                                    .frame(minHeight: 44)
                            }
                            .disabled(model.isLoading)
                        }
                    }
                    if let error = model.errorMessage {
                        Section {
                            Text(error)
                                .foregroundStyle(.red)
                                .fixedSize(horizontal: false, vertical: true)
                            if model.isLocalNetworkDeniedError {
                                Button("Open Settings") {
                                    openAppSettings()
                                }
                                .frame(minHeight: 44)
                                .accessibilityIdentifier("pairing.sheet.openSettings")
                            }
                        }
                    }
                }
                .navigationTitle("Choose learner")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") {
                            model.clearError()
                            householdPairing = nil
                        }
                        .disabled(model.isLoading)
                    }
                }
                .onDisappear {
                    if !model.isPaired {
                        model.clearError()
                    }
                }
                .interactiveDismissDisabled(model.isLoading)
            }
        }
    }

    private func pairingHeader(isCompact: Bool) -> some View {
        VStack(alignment: .leading, spacing: isCompact ? 18 : 24) {
            Text("Sotto")
                .font(.system(size: isCompact ? 52 : 62, weight: .bold, design: .serif))
                .foregroundStyle(SottoTheme.ink)

            VStack(alignment: .leading, spacing: 10) {
                Text("Pair this device")
                    .font(isCompact ? .title2.bold() : .title.bold())
                    .foregroundStyle(SottoTheme.ink)
                Text("Enter your Sotto server address and its access password, or scan the pairing QR from Settings > Devices on that server.")
                    .font(isCompact ? .body : .title3)
                    .foregroundStyle(SottoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                PrivacyPolicyLink()
                Button("Join a partner game") { model.openPlay() }
                    .buttonStyle(SottoSecondaryButtonStyle())
            }
        }
    }

    private var serverPairingForm: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("sotto.example.com", text: $serverAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .font(.body.monospaced())
                .padding(14)
                .background(SottoTheme.surface)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(SottoTheme.line)
                )

            SecureField("Access password", text: $accessPassword)
                .textContentType(.password)
                .padding(14)
                .background(SottoTheme.surface)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(SottoTheme.line)
                )

            Button {
                Task {
                    householdPairing = await model.prepareServerPairing(urlText: serverAddress, password: accessPassword)
                    accessPassword = ""
                }
            } label: {
                Label("Continue to learners", systemImage: "checkmark.shield")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(SottoPrimaryButtonStyle())
            .disabled(serverAddress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isLoading)

            Text("Leave the password empty if this server has none.")
                .font(.footnote)
                .foregroundStyle(SottoTheme.muted)
        }
    }

    private func openAppSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        openURL(url)
    }

    private var manualPairingForm: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("Paste pairing link", text: $manualCode)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .font(.body.monospaced())
                .padding(14)
                .background(SottoTheme.surface)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(SottoTheme.line)
                )

            Button {
                Task {
                    await model.pair(with: manualCode)
                }
            } label: {
                Label("Pair from link", systemImage: "link")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(SottoSecondaryButtonStyle())
            .disabled(manualCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    private var scannerPanel: some View {
        QRScannerPanel { value in
            guard householdPairing == nil, !model.isLoading else { return }
            Task {
                await model.pair(with: value)
            }
        }
    }
}

private struct QRScannerPanel: View {
    let onCode: (String) -> Void
    @State private var isScanning = false

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            if isScanning {
                QRScannerView(onCode: onCode)
                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 22, style: .continuous)
                            .stroke(.white.opacity(0.64), lineWidth: 1)
                    )
            } else {
                Button {
                    isScanning = true
                } label: {
                    Label("Open camera", systemImage: "camera")
                }
                .buttonStyle(SottoPrimaryButtonStyle())
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            VStack(alignment: .leading, spacing: 8) {
                Label("Scan pairing code", systemImage: "qrcode.viewfinder")
                    .font(.headline)
                Text("The scan happens locally. Your server URL and access token stay on this device.")
                    .font(.callout)
                    .foregroundStyle(SottoTheme.cameraCaption)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(SottoTheme.onCameraOverlay)
            .padding(18)
            .background(SottoTheme.cameraOverlay)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(18)
        }
        .background(Color.black)
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .shadow(color: .black.opacity(0.18), radius: 28, y: 18)
    }
}

struct QRScannerView: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onCode: onCode)
    }

    func makeUIViewController(context: Context) -> QRScannerViewController {
        QRScannerViewController(coordinator: context.coordinator)
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {}

    final class Coordinator {
        private let onCode: (String) -> Void
        private var lastValue: String?

        init(onCode: @escaping (String) -> Void) {
            self.onCode = onCode
        }

        func handle(value: String) {
            guard value != lastValue else { return }
            lastValue = value
            onCode(value)
        }
    }
}

final class QRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let coordinator: QRScannerView.Coordinator
    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "fm.sotto.pairing-camera")
    private var isVisible = false
    private var isConfigured = false
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var rotationCoordinator: AVCaptureDevice.RotationCoordinator?
    private var previewRotationObservation: NSKeyValueObservation?
    private let messageLabel = UILabel()

    init(coordinator: QRScannerView.Coordinator) {
        self.coordinator = coordinator
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        configureMessageLabel()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
        updatePreviewOrientation()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        isVisible = true
        updatePreviewOrientation()
        requestCameraAccess()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate { [weak self] _ in
            self?.previewLayer?.frame = CGRect(origin: .zero, size: size)
            self?.updatePreviewOrientation()
        } completion: { [weak self] _ in
            self?.previewLayer?.frame = self?.view.bounds ?? .zero
            self?.updatePreviewOrientation()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isVisible = false
        sessionQueue.async {
            if self.session.isRunning {
                self.session.stopRunning()
            }
        }
    }

    private func configureMessageLabel() {
        messageLabel.text = "Camera unavailable. Paste the pairing link instead."
        messageLabel.textColor = .white
        messageLabel.font = .preferredFont(forTextStyle: .headline)
        messageLabel.textAlignment = .center
        messageLabel.numberOfLines = 0
        messageLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(messageLabel)

        NSLayoutConstraint.activate([
            messageLabel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            messageLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            messageLabel.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 32),
            messageLabel.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -32)
        ])
    }

    private func requestCameraAccess() {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            configureSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    guard let self, self.isVisible else { return }
                    if granted {
                        self.configureSession()
                    } else {
                        self.messageLabel.isHidden = false
                    }
                }
            }
        default:
            messageLabel.isHidden = false
        }
    }

    private func configureSession() {
        if isConfigured {
            startSession()
            return
        }
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            messageLabel.isHidden = false
            return
        }

        do {
            let input = try AVCaptureDeviceInput(device: device)
            guard session.canAddInput(input) else {
                messageLabel.isHidden = false
                return
            }
            session.addInput(input)
        } catch {
            messageLabel.isHidden = false
            return
        }

        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else {
            messageLabel.isHidden = false
            return
        }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]

        let previewLayer = AVCaptureVideoPreviewLayer(session: session)
        previewLayer.videoGravity = .resizeAspectFill
        previewLayer.frame = view.bounds
        view.layer.insertSublayer(previewLayer, at: 0)
        self.previewLayer = previewLayer
        let rotationCoordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: previewLayer)
        self.rotationCoordinator = rotationCoordinator
        previewRotationObservation = rotationCoordinator.observe(
            \.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]
        ) { [weak self] _, _ in
            // AVFoundation delivers preview rotation changes on the main queue.
            self?.updatePreviewOrientation()
        }
        updatePreviewOrientation()
        messageLabel.isHidden = true
        isConfigured = true
        startSession()
    }

    private func startSession() {
        sessionQueue.async {
            guard DispatchQueue.main.sync(execute: { self.isVisible }) else { return }
            if !self.session.isRunning {
                self.session.startRunning()
            }
        }
    }

    private func updatePreviewOrientation() {
        guard
            let connection = previewLayer?.connection,
            let videoRotationAngle = rotationCoordinator?.videoRotationAngleForHorizonLevelPreview,
            connection.isVideoRotationAngleSupported(videoRotationAngle)
        else {
            return
        }

        connection.videoRotationAngle = videoRotationAngle
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard
            isVisible,
            let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
            object.type == .qr,
            let value = object.stringValue
        else {
            return
        }

        coordinator.handle(value: value)
    }
}
