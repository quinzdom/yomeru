import AVFoundation

/// Reads a word aloud with the voice of the phone.
final class Speaker {
    private let synthesizer = AVSpeechSynthesizer()
    private let voice: AVSpeechSynthesisVoice?

    init() {
        let all = AVSpeechSynthesisVoice.speechVoices().filter { $0.language == "ja-JP" }
        voice = all.max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: "ja-JP")
        synthesizer.usesApplicationAudioSession = true
    }

    /// The person pressed the button, so it sounds even with the ringer off.
    func speak(_ text: String) {
        stop()
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? session.setActive(true)
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        utterance.rate = 0.45
        synthesizer.speak(utterance)
    }

    func stop() { if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) } }
}

/// The short soft sounds of swipe mode, made here rather than stored. Silent with the ringer off, and music goes on.
/// An actor: starting a sound can take a tenth of a second, and the next card must not wait for it.
actor Chime {
    nonisolated enum Sound: CaseIterable { case known, missed, back, goal }

    private static let rate = 44_100.0
    private var players: [Sound: AVAudioPlayer] = [:]

    /// Notes as (start in seconds, pitch, loudness): up a fifth for 読めた, one low soft note for 読めなかった, down a fifth for 戻る, a rising chord for the day's goal.
    private static func notes(_ s: Sound) -> [(Double, Double, Double)] {
        switch s {
        case .known: [(0, 783.99, 0.7), (0.055, 1174.66, 1)]
        case .missed: [(0, 293.66, 1)]
        case .back: [(0, 1174.66, 0.6), (0.055, 783.99, 0.7)]
        case .goal: [(0, 783.99, 0.6), (0.09, 987.77, 0.7), (0.18, 1174.66, 0.8), (0.27, 1567.98, 1)]
        }
    }

    /// Like a small wooden key: a quick start, a fourth harmonic that dies at once, gone within a quarter of a second.
    private static func wave(_ s: Sound) -> Data {
        let n = Int(rate * (s == .goal ? 0.7 : 0.32)), notes = notes(s)
        var samples = Data(capacity: n * 2)
        for i in 0..<n {
            let now = Double(i) / rate
            var x = 0.0
            for (start, pitch, loud) in notes where now >= start {
                let t = now - start, a = 2 * Double.pi * pitch * t
                x += loud * min(1, t / 0.003) * (sin(a) * exp(-t * 22) + 0.25 * sin(4 * a) * exp(-t * 90))
            }
            x *= min(1, Double(n - i) / (rate * 0.02)) // ends in silence, without a click
            withUnsafeBytes(of: Int16(max(-1, min(1, x * 0.22)) * 32_767).littleEndian) { samples.append(contentsOf: $0) }
        }
        var file = Data("RIFF".utf8)
        func add<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { file.append(contentsOf: $0) } }
        add(UInt32(36 + samples.count)); file.append(Data("WAVEfmt ".utf8)); add(UInt32(16)); add(UInt16(1)); add(UInt16(1))
        add(UInt32(rate)); add(UInt32(rate * 2)); add(UInt16(2)); add(UInt16(16)); file.append(Data("data".utf8)); add(UInt32(samples.count))
        return file + samples
    }

    /// Made ahead, so that the first swipe is not late.
    func prepare() {
        guard players.isEmpty else { return }
        try? AVAudioSession.sharedInstance().setCategory(.ambient)
        for s in Sound.allCases {
            players[s] = try? AVAudioPlayer(data: Self.wave(s), fileTypeHint: AVFileType.wav.rawValue)
            players[s]?.prepareToPlay()
        }
    }

    func play(_ s: Sound) {
        prepare()
        let session = AVAudioSession.sharedInstance()
        if session.category != .ambient { try? session.setCategory(.ambient) }
        players[s]?.currentTime = 0
        players[s]?.play()
    }
}
