import { afterEach, expect, it, vi } from "vite-plus/test";
const { platform, write, show, announce, alert } = vi.hoisted(() => ({
  platform: { OS: "android" },
  alert: vi.fn(),
  write: vi.fn(),
  show: vi.fn(),
  announce: vi.fn(),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: write }));
vi.mock("react-native", () => ({
  Platform: platform,
  Alert: { alert },
  ToastAndroid: { show, SHORT: 0 },
  AccessibilityInfo: { announceForAccessibility: announce },
}));
import { copyMessage } from "../../src/shared/clipboard.ts";

afterEach(() => {
  platform.OS = "android";
  vi.clearAllMocks();
});

it("copies the original message and preserves Android toast and accessibility feedback", async () => {
  const source = "**原文**\n\n`code`  ";
  write.mockResolvedValueOnce(true);
  await copyMessage(source);
  expect(announce).toHaveBeenCalledWith("已复制");
  expect(show).toHaveBeenCalledWith("已复制", 0);
  expect(write).toHaveBeenCalledExactlyOnceWith(source);
  write.mockRejectedValueOnce(new Error("denied"));
  await copyMessage(source);
  expect(show).toHaveBeenLastCalledWith("复制失败", 0);
  expect(announce).toHaveBeenLastCalledWith("复制失败");
  expect(alert).not.toHaveBeenCalled();
});

it("announces non-Android copy success without an alert and alerts only for failed writes", async () => {
  platform.OS = "ios";
  write.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error());
  await copyMessage("success");
  expect(announce).toHaveBeenCalledExactlyOnceWith("已复制");
  expect(alert).not.toHaveBeenCalled();

  await copyMessage("declined");
  await copyMessage("rejected");
  expect(alert.mock.calls).toEqual([["复制失败"], ["复制失败"]]);
  expect(announce).toHaveBeenCalledTimes(1);
  expect(show).not.toHaveBeenCalled();
});
