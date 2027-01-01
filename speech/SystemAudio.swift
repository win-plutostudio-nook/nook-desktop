// System audio only. The stream has no screen output and records no video.
import Foundation
import ScreenCaptureKit
import CoreMedia

@available(macOS 13.0, *)
final class Audio: NSObject, SCStreamOutput, SCStreamDelegate {
    var stream: SCStream?
    func start() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let display = content.displays.first else { exit(2) }
        let excluded = content.applications.filter { $0.bundleIdentifier == "app.nook.jianbai" }
        let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.excludesCurrentProcessAudio = true
        config.sampleRate = 16000
        config.channelCount = 1
        config.width = 2
        config.height = 2
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        let s = SCStream(filter: filter, configuration: config, delegate: self)
        stream = s
        try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: DispatchQueue(label: "nook.audio"))
        try await s.startCapture()
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) { exit(3) }
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, sampleBuffer.isValid, let data = sampleBuffer.dataBuffer else { return }
        let size = CMBlockBufferGetDataLength(data)
        guard size > 0 else { return }
        var bytes = Data(count: size)
        let code = bytes.withUnsafeMutableBytes { (ptr: UnsafeMutableRawBufferPointer) in
            CMBlockBufferCopyDataBytes(data, atOffset: 0, dataLength: size, destination: ptr.baseAddress!)
        }
        if code == 0 { FileHandle.standardOutput.write(bytes) }
    }
}
if #available(macOS 13.0, *) {
    let audio = Audio()
    Task {
        do { try await audio.start() } catch { exit(1) }
    }
    dispatchMain()
} else { exit(2) }
