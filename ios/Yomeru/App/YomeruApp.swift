import SwiftUI

@main
struct YomeruApp: App {
    @State private var app = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            CardScreen(app: app)
                .task { await app.start() }
                .onChange(of: phase) { old, new in
                    if new == .background { app.left() } else if new == .active, old != .active { app.cameBack() }
                }
        }
    }
}
