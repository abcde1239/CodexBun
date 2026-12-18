import { expect, it, vi } from "vite-plus/test";
import { sharedProjectRead } from "@host/workspace/projects/sharedProjectRead.ts";
it("shares only simultaneous reads for the same project owner and page", async () => {
  const reads = sharedProjectRead<number>();
  const owner = {};
  const gate = Promise.withResolvers<number>();
  const load = vi.fn(() => gate.promise);
  const first = reads.run(owner, "root", load);
  expect(reads.run(owner, "root", load)).toBe(first);
  const another = reads.run(owner, "next", load);
  expect(another).not.toBe(first);
  expect(reads.run({}, "root", load)).not.toBe(first);
  reads.clear();
  expect(reads.run(owner, "root", load)).not.toBe(first);
  gate.resolve(2);
  await first;
  expect(load).toHaveBeenCalledTimes(4);
  await expect(
    reads.run(owner, "root", async () => {
      throw Error("failed");
    }),
  ).rejects.toThrow("failed");
  await expect(reads.run(owner, "root", async () => 3)).resolves.toBe(3);
});
