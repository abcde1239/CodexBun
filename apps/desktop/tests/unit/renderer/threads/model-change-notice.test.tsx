import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import {
  didChangeModel,
  ModelChangeNotice,
} from "@renderer/features/threads/components/messages/ModelChangeNotice";

const first = { model: "gpt-6.2-astra" };

test("renders an accessible model change notice with display names", () => {
  const html = renderToStaticMarkup(
    createElement(ModelChangeNotice, { from: first, to: { model: "gpt-6.1-sol" } }),
  );
  expect(html).toContain("模型已从 GPT-6.2 Astra 更改为 GPT-6.1 Sol");
  expect(html).toContain('role="status"');
  expect(html).toContain('aria-hidden="true"');
});

test("does not change the notice when the source and target model are the same", () => {
  expect(didChangeModel(first, first)).toBe(false);
  const html = renderToStaticMarkup(createElement(ModelChangeNotice, { from: first, to: first }));
  expect(html).toContain("模型已从 GPT-6.2 Astra 更改为 GPT-6.2 Astra");
});
