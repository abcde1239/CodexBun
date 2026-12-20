import { selectMessages } from "@codexbun/presentation/locale";

export function notificationMessagesFor(isIOS: boolean) {
  const systemName = isIOS ? "iOS" : "Android";
  return selectMessages({
    "en-US": {
      notificationSettingsUnavailable: "Couldn't load system notification settings.",
      systemNotificationsEnabled: `${systemName} notifications are on`,
      completionNoticesEnabled: "Conversation completion notices are on",
      completionNoticesDisabled: "Conversation completion notices are off",
      loadingThreadNotificationSettings: "Loading conversation notification settings",
      threadResponseNotices: "In-conversation response notices",
      threadResponseNoticeHint:
        "Briefly shows a notice when a response finishes in this conversation. Failures and interruptions are always shown.",
      loadingSystemNotificationSettings: `Loading ${systemName} notification settings`,
      systemNotifications: `${systemName} notifications`,
      wakeRequestReceived: isIOS
        ? "The push service received the latest notification request."
        : "The push service received the latest wake request.",
      pushRegistered: isIOS
        ? "Push notifications are registered. They tell you there's new activity without showing conversation content."
        : "Instant push notifications are registered. Android also checks periodically when allowed.",
      pushUnavailable: isIOS
        ? "Instant push notifications are unavailable. If push isn't registered, you can check after unlocking your device."
        : "Instant push notifications are unavailable. This phone checks periodically when Android allows it.",
      bindToEnableNotifications: "Pair a computer to enable system notifications.",
      backgroundChecksRestricted: `${systemName} is restricting background checks. You can still try to register instant push if it's configured.`,
      backgroundNotificationHint: isIOS
        ? "Shared conversations follow your computer's notification rules. If push isn't registered, you can check after unlocking your device."
        : "Shared conversations follow your computer's notification rules. If instant push isn't registered, Android checks periodically, usually at least 15 minutes apart.",
      installRequired: isIOS
        ? "Install a CodexBun iOS development or release build to receive background notifications."
        : "Install a CodexBun Android development or release build to receive background notifications.",
      checkDesktopShare: "Make sure your computer is online and sharing is enabled.",
      checkDesktopResponses: "Check for desktop responses now",
      responsesChecked: "Checked for the latest responses.",
      notificationsDisabled: "Notifications are off. Check desktop sharing and system permissions.",
      notificationSyncFailed: "Couldn't sync. Make sure your computer is online and try again.",
      invalidFeed: "The desktop app returned an unrecognized notification status.",
      buildRequired: isIOS
        ? "Use a CodexBun iOS development build or installable package to enable system notifications."
        : "Use a CodexBun Android development build or installable package to enable system notifications.",
      channelName: "Desktop responses",
      permissionRequired: isIOS
        ? "Allow CodexBun to send notifications in iOS Settings."
        : "Allow CodexBun to send notifications in Android system settings and enable the Desktop responses notification category.",
      bindingChanged: "The pairing has changed.",
      noDeliveryMethod: `Instant push isn't registered, and ${systemName} background checks are unavailable.`,
    },
    "ja-JP": {
      notificationSettingsUnavailable: "システム通知の設定を読み込めませんでした。",
      systemNotificationsEnabled: `${systemName} の通知はオンです`,
      completionNoticesEnabled: "会話の完了通知はオンです",
      completionNoticesDisabled: "会話の完了通知はオフです",
      loadingThreadNotificationSettings: "会話の通知設定を読み込み中",
      threadResponseNotices: "会話内の応答通知",
      threadResponseNoticeHint:
        "この会話で回答が完了すると、短時間だけ通知を表示します。失敗や中断は常に表示します。",
      loadingSystemNotificationSettings: `${systemName} の通知設定を読み込み中`,
      systemNotifications: `${systemName} のシステム通知`,
      wakeRequestReceived: isIOS
        ? "プッシュサービスが直近の通知リクエストを受信しました。"
        : "プッシュサービスが直近の起動リクエストを受信しました。",
      pushRegistered: isIOS
        ? "プッシュ通知を登録しました。新しい動きがあったことだけを通知し、会話の内容は表示しません。"
        : "即時プッシュ通知を登録しました。Android で許可されている場合は定期的に確認します。",
      pushUnavailable: isIOS
        ? "現在、即時プッシュ通知を利用できません。プッシュ通知が未登録の場合は、端末のロックを解除してから確認できます。"
        : "現在、即時プッシュ通知を利用できません。Android で許可されている場合は、この端末が定期的に確認します。",
      bindToEnableNotifications: "PC とペアリングするとシステム通知を有効にできます。",
      backgroundChecksRestricted: `${systemName} がバックグラウンドでの確認を制限しています。即時プッシュ通知が設定済みであれば、引き続き登録を試せます。`,
      backgroundNotificationHint: isIOS
        ? "共有された会話は PC の通知ルールに従います。プッシュ通知が未登録の場合は、端末のロックを解除してから確認できます。"
        : "共有された会話は PC の通知ルールに従います。即時プッシュ通知が未登録の場合、Android は通常 15 分以上の間隔で定期的に確認します。",
      installRequired: isIOS
        ? "バックグラウンド通知を受け取るには、CodexBun の iOS 開発版または正式版をインストールしてください。"
        : "バックグラウンド通知を受け取るには、CodexBun の Android 開発版または正式版をインストールしてください。",
      checkDesktopShare: "PC がオンラインで、共有が有効になっていることを確認してください。",
      checkDesktopResponses: "PC からの応答を今すぐ確認",
      responsesChecked: "最新の応答を確認しました。",
      notificationsDisabled: "通知はオフです。PC の共有設定とシステムの権限を確認してください。",
      notificationSyncFailed:
        "同期できませんでした。PC がオンラインであることを確認してから再試行してください。",
      invalidFeed: "PC 側から認識できない通知ステータスが返されました。",
      buildRequired: isIOS
        ? "システム通知を有効にするには、CodexBun の iOS 開発版またはインストール用パッケージを使用してください。"
        : "システム通知を有効にするには、CodexBun の Android 開発版またはインストール用パッケージを使用してください。",
      channelName: "PC からの応答",
      permissionRequired: isIOS
        ? "iOS の設定で CodexBun の通知を許可してください。"
        : "Android のシステム設定で CodexBun の通知を許可し、「PC からの応答」通知カテゴリを有効にしてください。",
      bindingChanged: "ペアリング情報が変更されました。",
      noDeliveryMethod: `即時プッシュ通知が未登録で、${systemName} のバックグラウンド確認も利用できません。`,
    },
    "zh-CN": {
      notificationSettingsUnavailable: "无法读取系统通知设置。",
      systemNotificationsEnabled: `${systemName} 系统通知已开启`,
      completionNoticesEnabled: "会话完成提示已开启",
      completionNoticesDisabled: "会话完成提示已关闭",
      loadingThreadNotificationSettings: "正在读取会话通知设置",
      threadResponseNotices: "会话内响应通知",
      threadResponseNoticeHint: "当前会话的回复完成时，短暂显示完成提示。失败和中断始终显示。",
      loadingSystemNotificationSettings: `正在读取 ${systemName} 通知设置`,
      systemNotifications: `${systemName} 系统通知`,
      wakeRequestReceived: isIOS
        ? "推送服务已接收最近一次通知请求。"
        : "推送服务已接收最近一次唤醒请求。",
      pushRegistered: isIOS
        ? "推送已注册。通知仅提示有新动态，不包含会话内容。"
        : "即时推送已注册。Android 允许时也会定期检查。",
      pushUnavailable: isIOS
        ? "即时推送暂不可用。未注册推送时，可在解锁后检查。"
        : "即时推送暂不可用。手机会在 Android 允许时定期检查。",
      bindToEnableNotifications: "绑定电脑后可开启系统提醒。",
      backgroundChecksRestricted: `${systemName} 当前限制后台检查。已配置的即时推送仍可尝试注册。`,
      backgroundNotificationHint: isIOS
        ? "共享会话按电脑的通知规则提醒。未注册推送时，可在解锁后检查。"
        : "共享会话按电脑的通知规则提醒。即时推送未注册时，Android 定期检查，通常至少间隔 15 分钟。",
      installRequired: isIOS
        ? "请安装 CodexBun iOS 开发版或正式版以接收后台提醒。"
        : "请安装 CodexBun 安卓开发版或正式版以接收后台提醒。",
      checkDesktopShare: "请确认桌面端在线并已开启共享。",
      checkDesktopResponses: "立即检查桌面响应",
      responsesChecked: "已检查最新响应。",
      notificationsDisabled: "提醒已关闭，请检查桌面共享和系统权限。",
      notificationSyncFailed: "无法同步，请确认桌面端在线后重试。",
      invalidFeed: "桌面端返回了无法识别的通知状态。",
      buildRequired: isIOS
        ? "请使用 CodexBun iOS 开发版或安装包开启系统提醒。"
        : "请使用 CodexBun 安卓开发版或安装包开启系统提醒。",
      channelName: "桌面端响应",
      permissionRequired: isIOS
        ? "请在 iOS 系统设置中允许 CodexBun 发送通知。"
        : "请在 Android 系统设置中允许 CodexBun 发送通知，并开启「桌面端响应」通知类别。",
      bindingChanged: "绑定已变更。",
      noDeliveryMethod: `即时推送尚未注册，${systemName} 后台检查也不可用。`,
    },
  });
}
