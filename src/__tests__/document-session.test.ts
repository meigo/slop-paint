import { expect, it } from "vitest";
import { DocumentSession } from "../document/document-session";
const file = { name: "A.psd" } as FileSystemFileHandle;

it("invalidates competing opens immediately and other reads only on replacement", () => {
  const s = new DocumentSession();
  const read = s.track(),
    first = s.beginOpen(),
    second = s.beginOpen();
  expect(first()).toBe(false);
  expect(second()).toBe(true);
  expect(read()).toBe(true);
  s.replace(file);
  expect(second()).toBe(false);
  expect(read()).toBe(false);
  expect(s.file).toBe(file);
});

it("protects the original until Save As and clears file links on New", () => {
  const s = new DocumentSession();
  s.replace(file, true);
  const read = s.track();
  expect(s.file).toBeNull();
  expect(s.protectedSource).toBe(file);
  const copy = { name: "B.psd" } as FileSystemFileHandle;
  s.savedAs(copy);
  expect(read()).toBe(true);
  expect(s.file).toBe(copy);
  expect(s.protectedSource).toBeNull();
  s.replace();
  expect(s.file).toBeNull();
});

it("blocks overlapping saves of outgoing work and releases the workspace after failure", async () => {
  const events: boolean[] = [];
  const s = new DocumentSession((b) => events.push(b));
  await expect(
    s.preserveOutgoing(async () => {
      expect(s.replacing).toBe(true);
      await expect(s.preserveOutgoing(async () => {})).rejects.toThrow("in progress");
      throw new Error("quota");
    }),
  ).rejects.toThrow("quota");
  expect(s.replacing).toBe(false);
  expect(events).toEqual([true, false]);
});
