// Scan QR code (Attunement › Account): the camera, full screen, until it
// sees a QR code or Cancel is tapped. Answers what the code says, or nothing.

import AVFoundation
import UIKit

final class TbvScanCode: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  private let session = AVCaptureSession()
  private var done: ((String?) -> Void)?

  /// Asks for the camera if it hasn't been allowed yet, then shows it.
  static func scan(from shown: UIViewController, done: @escaping (Result<String?, Error>) -> Void) {
    let start = {
      let scanner = TbvScanCode()
      guard scanner.ready() else {
        done(.failure(ScanProblem.noCamera))
        return
      }
      scanner.done = { done(.success($0)) }
      scanner.modalPresentationStyle = .fullScreen
      shown.present(scanner, animated: true)
    }
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized:
      start()
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .video) { allowed in
        DispatchQueue.main.async {
          if allowed { start() } else { done(.failure(ScanProblem.notAllowed)) }
        }
      }
    default:
      done(.failure(ScanProblem.notAllowed))
    }
  }

  enum ScanProblem: LocalizedError {
    case notAllowed, noCamera
    var errorDescription: String? {
      switch self {
      case .notAllowed: return "TBV isn't allowed to use the camera. Turn it on in Settings › TBV."
      case .noCamera: return "This device's camera couldn't be used."
      }
    }
  }

  /// Connects the camera; false when it can't be used.
  private func ready() -> Bool {
    guard let camera = AVCaptureDevice.default(for: .video),
      let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input)
    else { return false }
    session.addInput(input)
    let output = AVCaptureMetadataOutput()
    guard session.canAddOutput(output) else { return false }
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    guard output.availableMetadataObjectTypes.contains(.qr) else { return false }
    output.metadataObjectTypes = [.qr]
    return true
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black

    let preview = AVCaptureVideoPreviewLayer(session: session)
    preview.videoGravity = .resizeAspectFill
    preview.frame = view.bounds
    view.layer.addSublayer(preview)

    let title = UILabel()
    title.text = "Scan QR code"
    title.textColor = .white
    title.font = .preferredFont(forTextStyle: .headline)
    title.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(title)

    let cancel = UIButton(type: .system)
    cancel.setTitle("Cancel", for: .normal)
    cancel.setTitleColor(.white, for: .normal)
    cancel.titleLabel?.font = .preferredFont(forTextStyle: .body)
    cancel.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
    cancel.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(cancel)

    NSLayoutConstraint.activate([
      title.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      title.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
      cancel.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
      cancel.centerYAnchor.constraint(equalTo: title.centerYAnchor),
    ])
    DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    view.layer.sublayers?.compactMap { $0 as? AVCaptureVideoPreviewLayer }.forEach { $0.frame = view.bounds }
  }

  @objc private func cancelTapped() {
    finish(nil)
  }

  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
    guard let code = objects.compactMap({ $0 as? AVMetadataMachineReadableCodeObject }).first?.stringValue else { return }
    finish(code)
  }

  private func finish(_ code: String?) {
    guard let done = done else { return }
    self.done = nil
    DispatchQueue.global(qos: .userInitiated).async { self.session.stopRunning() }
    dismiss(animated: true) { done(code) }
  }
}
