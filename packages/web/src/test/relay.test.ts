import { describe, expect, test } from "bun:test";
import { relayHeaders } from "../lib/relay";

describe("relayHeaders", () => {
  test("a stored upload is never rendered on this origin", () => {
    for (const type of ["application/xml", "text/html", "image/svg+xml", "text/csv", "application/pdf"]) {
      const h = relayHeaders(new Headers({ "content-type": type }));
      expect(h["content-security-policy"]).toBe("sandbox");
      expect(h["content-disposition"]).toBe("attachment");
      expect(h["x-content-type-options"]).toBe("nosniff");
    }
  });
  test("keeps the backend's file name", () => {
    const h = relayHeaders(new Headers({ "content-type": "application/xml", "content-disposition": "attachment; filename*=UTF-8''a.xml" }));
    expect(h["content-disposition"]).toBe("attachment; filename*=UTF-8''a.xml");
  });
  test("JSON passes as it is", () => {
    const type = "application/json; charset=UTF-8";
    expect(relayHeaders(new Headers({ "content-type": type }))).toEqual({ "content-type": type, "x-content-type-options": "nosniff" });
  });
});
