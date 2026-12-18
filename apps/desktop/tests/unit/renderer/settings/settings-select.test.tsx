// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { SettingsSelect } from "@renderer/features/settings/components/controls/SettingsSelect";
import { SettingsSelectRow } from "@renderer/features/settings/components/controls/SettingsSelectRow";

const options = [
  { value: "", label: "请选择", disabled: true },
  { value: "first", label: "第一个模型" },
  { value: "second", label: "第二个模型" },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

test("a nested form keeps the native ref, placeholder constraints and submitted value", async () => {
  const ref = createRef<HTMLSelectElement>();
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <form>
        <label>
          默认模型
          <SettingsSelect
            ref={ref}
            name="model"
            defaultValue=""
            required
            options={options}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        </label>
      </form>,
    ),
  );
  const select = ref.current!;
  const form = select.form!;
  expect(select.labels?.[0]?.textContent).toContain("默认模型");
  expect(select.options[0]?.disabled).toBe(true);
  expect(form.checkValidity()).toBe(false);
  await act(async () => {
    select.value = "second";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(form.checkValidity()).toBe(true);
  expect(new FormData(form).get("model")).toBe("second");
  expect(onChange).toHaveBeenCalledExactlyOnceWith("second");
});

test("the settings row keeps its accessible title and description and activates only enabled controls", async () => {
  const onChange = vi.fn();
  const render = (disabled: boolean) =>
    act(async () =>
      root.render(
        <SettingsSelectRow
          title="模型"
          description="用于新的聊天"
          value="first"
          options={options}
          disabled={disabled}
          onChange={onChange}
        />,
      ),
    );
  await render(false);
  const select = container.querySelector("select")!;
  const title = document.getElementById(select.getAttribute("aria-labelledby")!)!;
  expect(title.textContent).toBe("模型");
  expect(document.getElementById(select.getAttribute("aria-describedby")!)?.textContent).toBe(
    "用于新的聊天",
  );
  const showPicker = vi.fn();
  Object.defineProperty(select, "showPicker", { value: showPicker });
  await act(async () => title.click());
  expect(showPicker).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(select);
  expect(onChange).not.toHaveBeenCalled();
  await render(true);
  await act(async () => title.click());
  expect(showPicker).toHaveBeenCalledOnce();
  expect(select.disabled).toBe(true);
});
