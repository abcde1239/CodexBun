import { expect, it } from "vite-plus/test";
import { modelSelection } from "../../src/features/composer/modelSelection.ts";

const models = [
  { id: "a", label: "Model A", efforts: ["low", "high"], defaultEffort: "low" },
  { id: "b", label: "Model B", efforts: ["medium"], defaultEffort: "medium" },
];
const inherited = { model: "a", effort: "high" };

it("displays the selected or inherited effort beside its own model", () => {
  expect(modelSelection({}, inherited, models)).toMatchObject({
    modelName: "Model A",
    effort: "high",
  });
  expect(modelSelection({ model: "a", effort: "low" }, inherited, models).effort).toBe("low");
  expect(modelSelection({ model: "b" }, inherited, models)).toMatchObject({
    modelName: "Model B",
    effort: "medium",
  });
});

it("uses the catalog fallback only when reported and preserves older hosts", () => {
  expect(modelSelection({}, { model: "a" }, models).effort).toBe("low");
  expect(
    modelSelection({}, { model: "a" }, [{ id: "a", label: "A", efforts: ["high"] }]).effort,
  ).toBeUndefined();
  expect(modelSelection({}, undefined, models).effort).toBeUndefined();
});
