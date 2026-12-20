import { selectMessages } from "@codexbun/presentation/locale";

export function notificationMessagesFor(isIOS: boolean) {
  const systemName = isIOS ? "iOS" : "Android";
  return selectMessages({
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
