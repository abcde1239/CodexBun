import { expect, it, vi } from "vite-plus/test";
const { write, show, announce } = vi.hoisted(() => ({
  write: vi.fn(),
  show: vi.fn(),
  announce: vi.fn(),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: write }));
vi.mock("react-native", () => ({
  ToastAndroid: { show, SHORT: 0 },
  AccessibilityInfo: { announceForAccessibility: announce },
}));
import { copyMessage } from "../../native/messageActions.ts";

it("copies only the original message after choosing copy and reports clipboard denial", async () => {
  const source = "**原文**\n\n`code`  ";
  write.mockResolvedValueOnce(true);
  await copyMessage(source);
  await vi.waitFor(() => expect(announce).toHaveBeenCalledWith("已复制"));
  expect(write).toHaveBeenCalledExactlyOnceWith(source);
  write.mockRejectedValueOnce(new Error("denied"));
  await copyMessage(source);
  expect(show).toHaveBeenLastCalledWith("复制失败", 0);
});
