import Foundation

// Answers of ios/web/api.ts: keep both in step.

struct Empty: Decodable {}
struct Named: Decodable, Hashable, Identifiable {
    let value: String
    let label: String
    var id: String { value }
}
struct NumberOption: Decodable, Hashable, Identifiable {
    let value: Int
    let label: String
    var id: Int { value }
}
struct AppSettings: Decodable {
    var autoLockMinutes: Int
    var clipboardClearSeconds: Int
    var theme: String
    var locale: String
    var aliasProvider: String
    var neverFill: String
    var autoLockOptions: [NumberOption]
    var clipboardOptions: [NumberOption]
}
struct Boot: Decodable {
    let state: String
    let settings: AppSettings
    let strings: [String: String]
    let types: [Named]
    let kinds: [Named]
    let build: String
}
struct VaultState: Decodable { let state: String }
struct Unlocked: Decodable { let failed: Int }
struct Created: Decodable { let ok: Bool; let secretKey: String }
struct Enabled: Decodable { let enabled: Bool }
struct Outcome: Decodable { let ok: Bool; let error: String? }
struct Message: Decodable { let text: String; let left: String? }
struct NewID: Decodable { let id: String }

struct Row: Decodable, Identifiable, Hashable {
    let id: String
    let type: String
    let title: String
    let subtitle: String
    let otp: Bool
    let favorite: Bool
    let archived: Bool
    let initial: String
    let hue: Double
}
struct RowGroup: Decodable, Identifiable {
    let key: String
    let label: String
    let items: [Row]
    var id: String { key }
}
struct ItemList: Decodable {
    let sort: String
    let tags: [String]
    let hasArchived: Bool
    let groups: [RowGroup]
}

struct Detail: Decodable {
    struct Line: Decodable, Identifiable {
        let id: String
        let label: String
        let value: String
        let display: String
        let secret: Bool
        let mono: Bool
        let href: String?
    }
    struct Section: Decodable, Identifiable {
        let id: String
        let title: String
        let rows: [Line]
    }
    struct Passkey: Decodable { let rpId: String; let userName: String }
    struct Attachment: Decodable, Identifiable { let id: String; let name: String; let size: String }
    let id: String
    let title: String
    let typeName: String
    let favorite: Bool
    let archived: Bool
    let initial: String
    let hue: Double
    let tags: [String]
    let hasOtp: Bool
    let isPasskey: Bool
    let notes: String
    let sections: [Section]
    let sites: [Line]
    let passkey: Passkey?
    let attachments: [Attachment]
    let dates: [String]
}
struct Totp: Decodable { let code: String?; let secondsLeft: Int? }
struct CopyValue: Decodable { let text: String; let name: String }

/// The editor's copy of an item; api.ts merges it into the stored one.
struct Draft: Codable, Identifiable, Equatable {
    struct Site: Codable, Equatable { var href: String; var match: String }
    struct Field: Codable, Identifiable, Equatable {
        var id: String
        var label: String
        var kind: String
        var value: String
        var concealed: Bool?
        var name: String
        var custom: Bool
        var isSecret: Bool { concealed == true || kind == "password" }
    }
    struct Section: Codable, Identifiable, Equatable {
        var id: String
        var title: String?
        var fields: [Field]
    }
    var id: String
    var isNew: Bool
    var type: String
    var title: String
    var uris: [Site]
    var sections: [Section]
    var notes: String
    var totp: String
    var tags: String
}
struct SaveResult: Decodable { let errors: [String: String]; let id: String? }
struct PasswordInfo: Decodable { let score: Int; let label: String; let reused: String }
struct Password: Decodable { let password: String }
struct Alias: Decodable { let alias: String }
struct ScannedCode: Decodable { let totp: String }

struct GeneratorPrefs: Codable, Equatable {
    struct Size: Codable, Equatable {
        var password: Int
        var passphrase: Int
        var pin: Int
    }
    var kind: String
    var size: Size
    var uppercase: Bool
    var digits: Bool
    var symbols: Bool
    var avoidAmbiguous: Bool
    var separator: String
    var length: Int {
        get { kind == "pin" ? size.pin : kind == "passphrase" ? size.passphrase : size.password }
        set { if kind == "pin" { size.pin = newValue } else if kind == "passphrase" { size.passphrase = newValue } else { size.password = newValue } }
    }
}
struct Generated: Decodable {
    let prefs: GeneratorPrefs
    let min: Int
    let max: Int
    let password: String
    let score: Int
    let label: String
}

struct Audit: Decodable {
    struct Issue: Decodable, Identifiable { let itemId: String; let title: String; let hint: String; var id: String { itemId } }
    struct Section: Decodable, Identifiable { let category: String; let title: String; let rows: [Issue]; var id: String { category } }
    struct Duplicate: Decodable, Identifiable { let id: String; let title: String; let items: [Issue] }
    struct Ignored: Decodable, Identifiable {
        let category: String; let itemId: String; let title: String; let hint: String
        var id: String { category + itemId }
    }
    let score: Int
    let note: String?
    let band: String
    let bandText: String
    let count: Int
    let sections: [Section]
    let duplicates: [Duplicate]
    let ignored: [Ignored]
}

struct SyncInfo: Decodable {
    let kind: String
    let text: String
    let email: String?
    let serverUrl: String
    let enabled: Bool
    let configured: Bool
    let lastSync: String
    let lastError: String
}
struct AccountInfo: Decodable { let email: String?; let serverUrl: String }
struct Removed: Decodable { let removed: Int? }
struct Kit: Decodable { let secretKey: String; let filename: String; let text: String }
struct ImportPreview: Decodable { let needPassword: Bool; let format: String; let count: Int; let titles: [String]; let types: String }
struct Export: Decodable { let filename: String; let text: String }
struct FileData: Decodable { let name: String; let dataB64: String }
struct OneTimeLink: Decodable { let url: String }
struct AliasStatus: Decodable { let configured: Bool }

struct VersionList: Decodable {
    struct Version: Decodable, Identifiable { let index: Int; let when: String; let ago: String; let newest: Bool; var id: Int { index } }
    let versions: [Version]
}
struct TrashList: Decodable { let items: [Row] }
struct Purged: Decodable { let purged: Int }
struct PasskeyList: Decodable {
    struct Key: Decodable, Identifiable { let id: String; let rpId: String; let userName: String; let created: String }
    let passkeys: [Key]
}
struct TagList: Decodable {
    struct Tag: Decodable, Identifiable { let name: String; let count: Int; var id: String { name } }
    let tags: [Tag]
}
struct TagChange: Decodable { let ok: Bool; let changed: Int }
struct InboxList: Decodable {
    struct Share: Decodable, Identifiable { let id: String; let title: String; let from: String }
    let shares: [Share]
}
