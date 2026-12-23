import Foundation

/// Tells the app when one of its settings may have changed, including changes
/// made from outside: a management profile being installed or removed, or a
/// `defaults write` in Terminal.
///
/// Two signals are used because neither is documented to cover every case:
/// key-value observing, which reports changes made by other processes, and
/// the general "defaults changed" notification. Both can fire when nothing
/// relevant changed, so the receiver should compare values before acting.
final class PrefsObserver: NSObject {
    private let defaults: UserDefaults
    private let keys: [String]
    private let onChange: @Sendable () -> Void
    private var token: NSObjectProtocol?

    /// - Parameter onChange: may be called on any thread, and more than once
    ///   for one change.
    init(defaults: UserDefaults, keys: [String], onChange: @escaping @Sendable () -> Void) {
        self.defaults = defaults
        self.keys = keys
        self.onChange = onChange
        super.init()
        for key in keys {
            defaults.addObserver(self, forKeyPath: key, options: [], context: nil)
        }
        token = NotificationCenter.default.addObserver(
            forName: UserDefaults.didChangeNotification, object: nil, queue: nil
        ) { _ in
            onChange()
        }
    }

    deinit {
        for key in keys {
            defaults.removeObserver(self, forKeyPath: key)
        }
        if let token {
            NotificationCenter.default.removeObserver(token)
        }
    }

    override func observeValue(
        forKeyPath keyPath: String?,
        of object: Any?,
        change: [NSKeyValueChangeKey: Any]?,
        context: UnsafeMutableRawPointer?
    ) {
        onChange()
    }
}
