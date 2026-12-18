import { expect, test } from "bun:test";
import { rawHeaders } from "./raw";

test("PDFs and images are served inline, without sniffing", () => {
  const h = rawHeaders("application/pdf", "REP_1.pdf");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["content-disposition"]).toBeUndefined();
  expect(rawHeaders("image/jpeg", "a.jpg")["content-security-policy"]).toBeUndefined();
});

test("XML and anything else is a sandboxed download with a safely encoded name", () => {
  for (const mime of ["application/xml", "image/svg+xml", "application/octet-stream"]) {
    const h = rawHeaders(mime, "camt '1'\r\nx: y.xml");
    expect(h["content-disposition"]).toBe("attachment; filename*=UTF-8''camt%20%271%27%0D%0Ax%3A%20y.xml");
    expect(h["content-security-policy"]).toBe("sandbox");
    expect(h["x-content-type-options"]).toBe("nosniff");
  }
});
