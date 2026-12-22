// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act, createRef, StrictMode, useImperativeHandle } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ComposerAttachments } from "@renderer/features/composer/components/attachments/ComposerAttachments";
import { useComposerAttachments } from "@renderer/features/composer/hooks/useComposerAttachments";
import type { DesktopConversationEvent } from "@shared/conversation/conversation";
import { MAX_IMAGE_BYTES } from "@shared/composer/imageInput";
import { Chat } from "@renderer/features/threads/components/Chat";
import * as projectFiles from "@renderer/services/projectTools/files";
import {
  getConversationHistory,
  steerTurn,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";

vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  steerTurn: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(),
}));

// Synthetic signature bytes only; these tests do not need a decoded photograph.
const png = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10];
const jpeg = [0xff, 0xd8, 0xff, 0xd9];
function file(name = "test.png", type = "image/png", bytes = png) {
  return new File([new Uint8Array(bytes)], name, { type });
}

const ref = createRef<ReturnType<typeof useComposerAttachments>>();
function Draft({ disabled = false }) {
  const draft = useComposerAttachments();
  useImperativeHandle(ref, () => draft);
  return <ComposerAttachments items={draft.items} onRemove={draft.remove} disabled={disabled} />;
}
function draft() {
  if (!ref.current) throw new Error("Draft is not mounted");
  return ref.current;
}
let container: HTMLDivElement;
let root: Root;
async function render(disabled = false) {
  await act(async () =>
    root.render(
      <StrictMode>
        <Draft disabled={disabled} />
      </StrictMode>,
    ),
  );
}
beforeEach(async () => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  ({ container, root } = createRendererRoot());
  await render();
});
afterEach(async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  await removeRendererRoot(root, container);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function stubDialog() {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event("close"));
      },
    },
  });
}

// Give individual reads an explicit completion point; no timers or file-system fixtures.
function holdReads() {
  const held: { finish: () => Promise<void>; fail: () => void }[] = [];
  class HeldReader extends FileReader {
    override readAsDataURL(blob: Blob) {
      held.push({
        finish: () => {
          const done = new Promise<void>((resolve) => {
            this.addEventListener("loadend", () => resolve(), { once: true });
          });
          super.readAsDataURL(blob);
          return done;
        },
        fail: () => this.dispatchEvent(new ProgressEvent("error")),
      });
    }
  }
  vi.stubGlobal("FileReader", HeldReader);
  return held;
}
async function begin(files: File[]) {
  let done!: Promise<void>;
  await act(async () => {
    done = draft().add(files);
  });
  return { done };
}

test("previews both formats, including same-name files; a labeled button removes only its own image", async () => {
  expect(container.childElementCount).toBe(0);
  await act(async () => draft().add([file("fixture"), file("fixture", "image/jpeg", jpeg)]));
  const [first, second] = draft().images;
  expect(first.id).not.toBe(second.id);
  expect(first.url).toBe("data:image/png;base64,iVBORw0KGgo=");
  expect(second.url).toBe("data:image/jpeg;base64,/9j/2Q==");
  expect([...container.querySelectorAll("img")].map((img) => img.src)).toEqual([
    first.url,
    second.url,
  ]);
  const remove = container.querySelector<HTMLButtonElement>('button[aria-label="移除 fixture"]')!;
  expect(remove.dataset.hoverTag).toBe("移除 fixture");
  expect(remove.type).toBe("button");
  await render(true);
  expect(remove.disabled).toBe(true);
  await act(async () => remove.click());
  expect(draft().images).toHaveLength(2);
  await render();
  await act(async () => remove.click());
  expect(draft().images).toEqual([second]);
  await act(async () => draft().clear());
  expect(container.childElementCount).toBe(0);
});

test.each([
  ["non-image MIME", file("file.png", "text/plain")],
  ["unsupported image MIME", file("file.svg", "image/svg+xml")],
  ["empty file", file("empty.png", "image/png", [])],
  [
    "oversized invalid image without a decoder",
    new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], "large.png", { type: "image/png" }),
  ],
])("rejects %s before reading, leaving the previous draft intact", async (_label, invalid) => {
  await act(async () => draft().add([file()]));
  const existing = draft().images;
  const held = holdReads();
  await act(async () => draft().add([invalid]));
  expect(held).toHaveLength(0);
  expect(draft().images).toEqual(existing);
  expect(draft().reading).toBe(false);
  expect(draft().error).not.toBe("");
  await act(async () => draft().clear());
  expect(draft().error).toBe("");
});

test("oversized screenshots are fitted before encoding the inline attachment", async () => {
  const close = vi.fn();
  const drawImage = vi.fn();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 3840, height: 2160, close })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
    fillRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) => {
    done(
      type === "image/jpeg"
        ? file("small.jpg", type, jpeg)
        : new Blob([new Uint8Array(MAX_IMAGE_BYTES + 1)], { type }),
    );
  });
  const screenshot = new File(
    [Uint8Array.from(png), new Uint8Array(MAX_IMAGE_BYTES)],
    "screen.png",
    { type: "image/png" },
  );
  await act(async () => draft().add([screenshot]));
  expect(draft().error).toBe("");
  expect(draft().images[0]).toMatchObject({
    name: "screen.png",
    url: "data:image/jpeg;base64,/9j/2Q==",
  });
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2560, 1440);
  expect(close).toHaveBeenCalledOnce();
  expect(screenshot.size).toBeGreaterThan(MAX_IMAGE_BYTES);
});

test("a claimed PNG with JPEG bytes does not discard valid siblings; cancelling the picker is a no-op", async () => {
  await act(async () => draft().add([file(), file("fake.png", "image/png", jpeg)]));
  expect(draft().error).not.toBe("");
  expect(draft().images).toHaveLength(1);
  expect(draft().error).toContain("跳过 1 项");
  expect(draft().reading).toBe(false);
  const error = draft().error;
  await act(async () => draft().add([]));
  expect(draft().error).toBe(error);
  await act(async () => draft().add([file()]));
  expect(draft().error).toBe("");
  expect(draft().images).toHaveLength(2);
});

test("read errors release reserved slots, preserve existing images and end the reading state", async () => {
  await act(async () => draft().add([file()]));
  const existing = draft().images;
  const held = holdReads();
  const { done } = await begin([file()]);
  expect(draft().reading).toBe(true);
  await act(async () => {
    held[0].fail();
    await done;
  });
  expect(draft().reading).toBe(false);
  expect(draft().error).not.toBe("");
  expect(draft().images).toEqual(existing);
  const retry = await begin([file()]);
  await act(async () => {
    await held[1].finish();
    await retry.done;
  });
  expect(draft().images).toHaveLength(2);
});

test("concurrent adds reserve capacity and merge in selection order, not completion order", async () => {
  const prior = Array.from({ length: 18 }, (_, i) => file(String(i)));
  await act(async () => draft().add(prior));
  const held = holdReads();
  const first = await begin([file("first")]);
  const second = await begin([file("second")]);
  await act(async () => draft().add([file("third")]));
  expect(held).toHaveLength(2);
  expect(draft().error).not.toBe("");
  await act(async () => {
    await held[1].finish();
    await second.done;
  });
  expect(draft().reading).toBe(true);
  await act(async () => {
    await held[0].finish();
    await first.done;
  });
  expect(
    draft()
      .images.slice(-2)
      .map(({ name }) => name),
  ).toEqual(["first", "second"]);
  expect(draft().reading).toBe(false);
});

test("a late completion cannot restore an image removed during a read", async () => {
  await act(async () => draft().add([file("old")]));
  const held = holdReads();
  const { done } = await begin([file("new")]);
  await act(async () => draft().remove(draft().images[0].id));
  await act(async () => {
    await held[0].finish();
    await done;
  });
  expect(draft().images.map(({ name }) => name)).toEqual(["new"]);
});

test("clear and unmount abort pending reads; a late callback cannot change a new draft", async () => {
  const held = holdReads();
  const abort = vi.spyOn(FileReader.prototype, "abort");
  const old = await begin([file()]);
  await act(async () => draft().clear());
  expect(abort).toHaveBeenCalledTimes(1);
  expect(draft().reading).toBe(false);
  const replacement = await begin([file("replacement")]);
  await act(async () => {
    held[0].fail();
    await old.done;
  });
  expect(draft().error).toBe("");
  expect(draft().reading).toBe(true);
  await act(async () => root.render(null));
  expect(abort).toHaveBeenCalledTimes(2);
  await render();
  await act(async () => {
    await held[1].finish();
    await replacement.done;
  });
  expect(draft().images).toEqual([]);
  expect(draft().reading).toBe(false);
  expect(draft().error).toBe("");
});

test("clearing an in-flight native FileReader settles add without publishing a partial batch", async () => {
  await act(async () => {
    const cancelled = draft().add([file("old one"), file("old two")]);
    draft().clear();
    const replacement = draft().add([file("replacement")]);
    await Promise.all([cancelled, replacement]);
  });
  expect(draft().images.map(({ name }) => name)).toEqual(["replacement"]);
  expect(draft().error).toBe("");
  expect(draft().reading).toBe(false);
});

test("chat locks navigation while reading or holding an image-only draft and unlocks after removal or sending", async () => {
  const workspacePath = "project";
  const onNavigationLock = vi.fn();
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  vi.mocked(submitMessage).mockImplementationOnce(async ({ requestId }) => ({ requestId }));
  vi.mocked(subscribeConversation).mockReturnValue(() => {});
  await act(async () =>
    root.render(<Chat workspacePath={workspacePath} onNavigationLock={onNavigationLock} />),
  );
  expect(onNavigationLock).toHaveBeenLastCalledWith("");

  const reads = holdReads();
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const editor = container.querySelector("textarea")!;
  const send = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const attach = () =>
    act(async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [file()] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await attach();
  expect(onNavigationLock).toHaveBeenLastCalledWith(expect.stringMatching(/图片/));
  expect(editor.disabled).toBe(false);
  expect(send().disabled).toBe(true);
  expect(container.querySelector(".composer-attachments")).toBeNull();

  await act(async () => reads[0].finish());
  expect(onNavigationLock).toHaveBeenLastCalledWith(expect.stringMatching(/图片/));
  expect(editor.value).toBe("");
  expect(send().disabled).toBe(false);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="移除 test.png"]')!.click(),
  );
  expect(onNavigationLock).toHaveBeenLastCalledWith("");
  expect(send().disabled).toBe(true);

  await attach();
  await act(async () => reads[1].finish());
  await act(async () => send().click());
  expect(submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath,
    requestId: expect.any(String),
    text: "",
    images: ["data:image/png;base64,iVBORw0KGgo="],
  });
  // Hidden immediately, but retained until the scoped turn starts.
  expect(container.querySelector(".composer-attachments")).toBeNull();
  expect(onNavigationLock).toHaveBeenLastCalledWith(expect.stringContaining("回合进行中"));
  const requestId = vi.mocked(submitMessage).mock.calls[0][0].requestId;
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  await act(async () =>
    receive({
      workspacePath,
      requestId,
      event: { type: "turn", threadId: "thread", turnId: "turn" },
    }),
  );
  expect(container.querySelector(".composer-attachments")).toBeNull();
  await act(async () =>
    receive({
      workspacePath,
      requestId,
      event: { type: "completed", threadId: "thread", turnId: "turn" },
    }),
  );
  expect(onNavigationLock).toHaveBeenLastCalledWith("");
  expect(editor.disabled).toBe(false);
});

test("uses the same draft for picked and pasted files, previews safely, and retains it on rejection", async () => {
  stubDialog();
  vi.mocked(submitMessage).mockClear().mockRejectedValueOnce(new Error("拒绝附件"));
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  vi.mocked(subscribeConversation).mockReturnValue(() => {});
  await act(async () => root.render(<Chat workspacePath="mixed-attachments" />));
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const editor = container.querySelector("textarea")!;
  const reads = holdReads();
  const image = file("photo.png");
  const html = new File(
    ["<script>alert('preview')</script>" + "x".repeat(8192) + "UNSEEN"],
    "notes.html",
    { type: "text/html" },
  );

  function paste(data: object) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    editor.dispatchEvent(event);
    return event;
  }
  expect(paste({ files: [], items: [], types: ["text/plain"] }).defaultPrevented).toBe(false);
  await act(async () => {
    editTextarea(editor, "保留原稿");
    Object.defineProperty(picker, "files", { configurable: true, value: [image] });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => reads[0].finish());
  await act(async () => {
    const event = paste({
      files: [],
      types: ["Files"],
      items: [{ kind: "file", getAsFile: () => html }],
    });
    expect(event.defaultPrevented).toBe(true);
  });
  await act(async () => reads[1].finish());
  const openMore = () =>
    act(async () => {
      container
        .querySelector(".composer-add")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
  const details = () => container.querySelector(".composer-context-details");
  const clickMore = (text: string) =>
    act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>(".composer-add-panel button")]
        .find((button) => button.textContent === text)!
        .click();
    });
  await openMore();
  await clickMore("查看上下文详情");
  expect(details()?.textContent).toContain("notes.html · 整个文件，发送时准备");
  expect(details()?.textContent).toContain("photo.png · 整张图片");
  await openMore();
  await clickMore("隐藏上下文详情");
  expect(details()).toBeNull();

  const button = (name: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="查看 ${name}"]`)!;
  expect(button(image.name).querySelector("img")?.src).toBe("data:image/png;base64,iVBORw0KGgo=");
  await act(async () => button(image.name).click());
  const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
  expect(dialog().querySelector("img")?.alt).toBe(image.name);
  await act(async () => dialog().querySelector("button")!.click());
  expect(document.querySelector("dialog[open]")).toBeNull();
  expect(editor.value).toBe("保留原稿");

  await act(async () => button(html.name).click());
  expect(dialog().querySelector("pre")?.textContent).toContain("<script>alert('preview')</script>");
  expect(dialog().querySelector("script")).toBeNull();
  expect(dialog().textContent).not.toContain("UNSEEN");
  expect(dialog().textContent).toContain("8 KiB");
  await act(async () => dialog().querySelector("button")!.click());
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
  );
  expect(submitMessage).toHaveBeenCalledOnce();
  expect(vi.mocked(submitMessage).mock.calls[0][0]).toMatchObject({
    text: "保留原稿",
    images: ["data:image/png;base64,iVBORw0KGgo="],
    attachments: [
      {
        name: html.name,
        mimeType: html.type,
        base64: Buffer.from(
          "<script>alert('preview')</script>" + "x".repeat(8192) + "UNSEEN",
        ).toString("base64"),
      },
    ],
  });
  expect(button(html.name)).toBeTruthy();
  expect(editor.value).toBe("保留原稿");
  const oversized = new File([new Uint8Array(4 * 1024 * 1024)], "album.jpg", {
    type: "image/jpeg",
  });
  await act(async () => paste({ files: [oversized], types: ["Files"] }));
  expect(container.textContent).not.toContain("512 KiB");
  expect(container.querySelector(".composer-feedback")).toBeNull();
  expect(document.querySelector(".app-notification")?.textContent).toContain("无法添加");
  expect(reads).toHaveLength(2);
});

test("shows the mixed main input before its receipt and keeps the mixed steer in its own message", async () => {
  const workspacePath = "live-mixed-attachments";
  const target = { threadId: "mixed-thread", turnId: "mixed-turn" };
  const firstImage = { file: file("first.png"), url: "data:image/png;base64,iVBORw0KGgo=" };
  const steerImage = {
    file: file("steer.jpg", "image/jpeg", jpeg),
    url: "data:image/jpeg;base64,/9j/2Q==",
  };
  const submit = Promise.withResolvers<Awaited<ReturnType<typeof submitMessage>>>();
  const steer = Promise.withResolvers<Awaited<ReturnType<typeof steerTurn>>>();
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  vi.mocked(subscribeConversation).mockReturnValue(() => {});
  vi.mocked(submitMessage).mockClear().mockReturnValueOnce(submit.promise);
  vi.mocked(steerTurn).mockReturnValueOnce(steer.promise);
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  const editor = container.querySelector("textarea")!;
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const read = holdReads();
  async function draftInput(text: string, image: File, stem: string, index: number) {
    await act(async () => {
      editTextarea(editor, text);
      Object.defineProperty(picker, "files", {
        configurable: true,
        value: [image, new File([stem], `${stem}.txt`, { type: "text/plain" })],
      });
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => read[index].finish());
    await act(async () => read[index + 1].finish());
  }
  const clickSend = () =>
    act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  const messages = () => [...container.querySelectorAll(".chat-user-message")];
  function expectMessage(node: Element, text: string, image: typeof firstImage, stem: string) {
    expect(node.querySelector(".chat-user-prompt")?.textContent).toBe(text);
    expect(
      [...node.querySelectorAll<HTMLImageElement>(".user-attachment-image img")].map(
        ({ alt, src }) => [alt, src],
      ),
    ).toEqual([[image.file.name, image.url]]);
    expect(
      [...node.querySelectorAll(".user-file-attachment bdi")].map((entry) => entry.textContent),
    ).toEqual([`${stem}.txt`]);
  }
  await draftInput("Original text", firstImage.file, "first", 0);
  await clickSend();
  expect(editor.value).toBe("");
  expect(container.querySelector(".composer-attachments")).toBeNull();
  const [request] = vi.mocked(submitMessage).mock.lastCall!;
  expect(request).toMatchObject({
    text: "Original text",
    images: [firstImage.url],
    attachments: [{ name: "first.txt", mimeType: "text/plain", base64: "Zmlyc3Q=" }],
  });
  expect(messages()).toHaveLength(1);
  expectMessage(messages()[0], "Original text", firstImage, "first");
  expect(messages()[0].querySelector(".user-file-attachment small")).toBeNull();
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  await act(async () => {
    submit.resolve({ requestId: request.requestId });
    receive({
      workspacePath,
      requestId: "foreign-request",
      event: {
        type: "turn",
        ...target,
        fileAttachments: [{ name: "foreign.txt", index: 0, preparation: { kind: "reference" } }],
      },
    });
  });
  expectMessage(messages()[0], "Original text", firstImage, "first");
  expect(messages()[0].querySelector(".user-file-attachment small")).toBeNull();
  await act(async () => {
    receive({
      workspacePath,
      requestId: request.requestId,
      event: {
        type: "turn",
        ...target,
        fileAttachments: [{ name: "first.txt", index: 0, preparation: { kind: "body" } }],
      },
    });
  });
  expect(messages()[0].querySelector(".user-file-attachment small")?.textContent).toBe("正文");
  const emit = (event: DesktopConversationEvent["event"]) =>
    act(async () => receive({ workspacePath, requestId: request.requestId, event }));
  const stream = (itemId: string, text: string) =>
    emit({ ...target, type: "delta", itemId, text, phase: "commentary" });
  const activity = () => [...container.querySelectorAll(".chat-reply, .chat-user-prompt")];
  await stream("before", "Existing row");
  const existing = container.querySelector(".chat-reply");
  await draftInput("More text", steerImage.file, "steer", 2);
  await clickSend();
  expect(editor.value).toBe("");
  expect(container.querySelector(".composer-attachments")).toBeNull();
  expect(steerTurn).toHaveBeenCalledExactlyOnceWith({
    ...target,
    workspacePath,
    requestId: request.requestId,
    text: "More text",
    images: [steerImage.url],
    attachments: [{ name: "steer.txt", mimeType: "text/plain", base64: "c3RlZXI=" }],
  });
  expect(messages()).toHaveLength(1);
  await stream("before", " updated");
  await stream("middle", "New before first ACK");
  await act(async () =>
    steer.resolve({
      turnId: target.turnId,
      fileAttachments: [{ name: "steer.txt", index: 1, preparation: { kind: "body" } }],
    }),
  );
  expect(messages()).toHaveLength(2);
  expectMessage(messages()[0], "Original text", firstImage, "first");
  expectMessage(messages()[1], "本回合补充：More text", steerImage, "steer");
  expect(messages()[0].querySelector(".user-file-attachment small")?.textContent).toBe("正文");
  expect(messages()[1].querySelector(".user-file-attachment small")?.textContent).toBe("正文");
  expect(activity()[1]).toBe(existing);
  expect(activity().map((row) => row.textContent)).toEqual([
    "Original text",
    "Existing row updated",
    "本回合补充：More text",
    "New before first ACK",
  ]);
  await emit({
    ...target,
    type: "message",
    itemId: "before",
    text: "Existing row completed after ACK",
    phase: "commentary",
  });
  expect(activity()[1]).toBe(existing);

  const secondSteer = Promise.withResolvers<Awaited<ReturnType<typeof steerTurn>>>();
  vi.mocked(steerTurn).mockReturnValueOnce(secondSteer.promise);
  await act(async () => {
    editTextarea(editor, "Second steer");
  });
  await clickSend();
  await stream("after", "New before second ACK");
  await act(async () => secondSteer.resolve({ turnId: target.turnId }));
  await stream("latest", "New after second ACK");
  expect(activity().map((row) => row.textContent)).toEqual([
    "Original text",
    "Existing row completed after ACK",
    "本回合补充：More text",
    "New before first ACK",
    "本回合补充：Second steer",
    "New before second ACK",
    "New after second ACK",
  ]);

  const foreignSteer = Promise.withResolvers<Awaited<ReturnType<typeof steerTurn>>>();
  vi.mocked(steerTurn).mockReturnValueOnce(foreignSteer.promise);
  await draftInput("Retain this draft", steerImage.file, "pending", 4);
  await clickSend();
  await act(async () =>
    foreignSteer.resolve({
      turnId: "foreign-turn",
      fileAttachments: [{ name: "pending.txt", index: 0, preparation: { kind: "body" } }],
    }),
  );
  expect(messages()).toHaveLength(3);
  expect(editor.value).toBe("Retain this draft");
  expect(
    container.querySelector('.composer-attachments [aria-label="查看 pending.txt"]'),
  ).not.toBeNull();
});

test("opens each live PDF by its acknowledged turn-wide index before restoring history", async () => {
  stubDialog();
  const workspacePath = "live-document-previews";
  const target = { threadId: "live-doc-thread", turnId: "live-doc-turn" };
  const pages = new Map([
    [0, "FIRST_DOCUMENT"],
    [2, "SECOND_DOCUMENT"],
    [4, "THIRD_DOCUMENT"],
  ]);
  const openDocument = vi
    .spyOn(projectFiles, "getHistoricalDocument")
    .mockImplementation(async ({ index }) => {
      const text = pages.get(index);
      if (!text) throw new Error("Unexpected history document index");
      return { text, documentPage: { kind: "pdf", page: 1, pageCount: 2, truncated: false } };
    });
  const history = vi.mocked(getConversationHistory).mockClear().mockResolvedValue([]);
  vi.mocked(subscribeConversation).mockReturnValue(() => {});
  vi.mocked(submitMessage).mockImplementationOnce(async ({ requestId }) => ({ requestId }));
  const names = ["first.pdf", "second.pdf", "second.pdf"];
  const excerpt = (name: string, index: number) =>
    ({
      name,
      index,
      preparation: { kind: "excerpt", range: { kind: "pdf", page: 1 } },
    }) as const;
  vi.mocked(steerTurn)
    .mockReset()
    .mockResolvedValueOnce({ turnId: target.turnId, fileAttachments: [excerpt(names[1], 2)] })
    .mockResolvedValueOnce({ turnId: target.turnId, fileAttachments: [excerpt(names[2], 4)] })
    .mockResolvedValueOnce({
      turnId: target.turnId,
      fileAttachments: [
        {
          ...excerpt("unconfirmed.pdf", 0),
          historyIndexUnconfirmed: true,
        },
      ],
    })
    .mockResolvedValueOnce({ turnId: target.turnId });
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  const historyReads = history.mock.calls.length;
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const editor = container.querySelector("textarea")!;
  const reads = holdReads();
  async function send(name: string, index: number) {
    await act(async () => {
      editTextarea(editor, `input-${index}`);
      Object.defineProperty(picker, "files", {
        configurable: true,
        value: [new File([`%PDF-fixture-${index}`], name, { type: "application/pdf" })],
      });
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => reads[index].finish());
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
    );
  }
  await send(names[0], 0);
  const [{ requestId }] = vi.mocked(submitMessage).mock.lastCall!;
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  await act(async () =>
    receive({
      workspacePath,
      requestId,
      event: { type: "turn", ...target, fileAttachments: [excerpt(names[0], 0)] },
    }),
  );
  await send(names[1], 1);
  await send(names[2], 2);
  await send("unconfirmed.pdf", 3);
  await send("no-receipt.pdf", 4);
  const files = [...container.querySelectorAll(".chat-user-message .user-file-attachment")];
  expect(files.map((file) => [file.tagName, file.querySelector("bdi")?.textContent])).toEqual([
    ["BUTTON", "first.pdf"],
    ["BUTTON", "second.pdf"],
    ["BUTTON", "second.pdf"],
    ["SPAN", "unconfirmed.pdf"],
    ["SPAN", "no-receipt.pdf"],
  ]);
  expect(files[3].querySelector("small")?.textContent).toContain("摘录");
  for (const [i, [index, text]] of [...pages].entries()) {
    await act(async () => (files[i] as HTMLButtonElement).click());
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
    expect(dialog.querySelector('[aria-label="文档内容"]')?.textContent).toBe(text);
    expect(openDocument).toHaveBeenLastCalledWith({
      workspacePath,
      ...target,
      index,
      documentRange: { kind: "pdf", page: 1, visual: true },
    });
    await act(async () => dialog.querySelector<HTMLButtonElement>("button")!.click());
  }
  expect(openDocument).toHaveBeenCalledTimes(3);
  expect(history).toHaveBeenCalledTimes(historyReads);
});

test.each([
  ["webp", "RIFF1234WEBP"],
  ["bmp", "BM1234567890"],
  ["avif", "1234ftypavif"],
])("only decodes signed %s sources, then validates the PNG replacement", async (ext, header) => {
  const close = vi.fn();
  const decode = vi.fn(async () => ({ width: 16, height: 16, close }));
  vi.stubGlobal("createImageBitmap", decode);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(file()));
  const source = new File([header], `source.${ext}`, { type: "application/octet-stream" });
  await act(async () => draft().add([file(`fake.${ext}`, `image/${ext}`), source, file()]));
  expect(decode).toHaveBeenCalledExactlyOnceWith(source);
  expect(close).toHaveBeenCalledOnce();
  expect(draft().images.map((image) => image.name)).toEqual([source.name, "test.png"]);
  expect(draft().images[0].url).toMatch(/^data:image\/png;/);
  expect(draft().error).toContain("跳过 1 项");
});

test.each([
  ["firmware.hex", "readable"],
  ["renamed.txt", ":00000001FF"],
  ["app.EXE", "plain"],
])("shows only attachment metadata for %s", async (name, body) => {
  stubDialog();
  await act(async () => draft().add([new File([body], name, { type: "text/plain" })]));
  await act(async () =>
    container.querySelector<HTMLButtonElement>(".composer-file-preview")!.click(),
  );
  const dialog = document.querySelector(".draft-file-preview");
  expect(dialog?.textContent).toContain(name);
  expect(dialog?.querySelector("pre")).toBeNull();
});

test("resource menu removes only the selected attachment and cannot remove while locked", async () => {
  await act(async () => draft().add([file("same"), file("same", "image/jpeg", jpeg)]));
  const [first] = draft().images;
  const open = () =>
    act(async () => {
      container
        .querySelectorAll(".composer-attachment-thumb")[1]!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
    });
  const remove = () =>
    document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="移除"]');
  await render(true);
  await open();
  expect(remove()).toBeNull();
  expect(document.querySelector('[aria-label="另存为图片"]')).not.toBeNull();
  await render();
  await open();
  await act(async () => remove()!.click());
  expect(draft().images).toEqual([first]);
});
