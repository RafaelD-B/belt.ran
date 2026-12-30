import { beforeEach, describe, expect, it } from "vitest";
import {
  applyUiZoom,
  cssZoomFactor,
  clampEditorFont,
  clampUiZoom,
  loadEditorFont,
  loadUiZoom,
  saveEditorFont,
  saveUiZoom,
  stepEditorFont,
  stepUiZoom,
  uiZoomLabel,
  UI_ZOOM,
} from "./zoom";

beforeEach(() => localStorage.clear());

describe("zoom da interface", () => {
  it("clampa dentro do intervalo", () => {
    expect(clampUiZoom(0.1)).toBe(UI_ZOOM.min);
    expect(clampUiZoom(9)).toBe(UI_ZOOM.max);
    expect(clampUiZoom(1)).toBe(1);
    expect(clampUiZoom(NaN)).toBe(UI_ZOOM.default);
  });
  it("passo aumenta/diminui e respeita o limite", () => {
    expect(stepUiZoom(1, 1)).toBe(1.1);
    expect(stepUiZoom(1, -1)).toBe(0.9);
    expect(stepUiZoom(UI_ZOOM.max, 1)).toBe(UI_ZOOM.max);
    expect(stepUiZoom(UI_ZOOM.min, -1)).toBe(UI_ZOOM.min);
  });
  it("persiste e recarrega (clampado)", () => {
    saveUiZoom(1.3);
    expect(loadUiZoom()).toBe(1.3);
    localStorage.setItem("beltran.zoom.ui", "5");
    expect(loadUiZoom()).toBe(UI_ZOOM.max);
  });
  it("rótulo em porcentagem", () => {
    expect(uiZoomLabel(1)).toBe("100%");
    expect(uiZoomLabel(1.1)).toBe("110%");
  });
});

describe("zoom do editor (fontSize)", () => {
  it("clampa e arredonda", () => {
    expect(clampEditorFont(2)).toBe(10);
    expect(clampEditorFont(100)).toBe(30);
    expect(clampEditorFont(13.6)).toBe(14);
  });
  it("passo e persistência", () => {
    expect(stepEditorFont(13, 1)).toBe(14);
    expect(stepEditorFont(13, -1)).toBe(12);
    saveEditorFont(18);
    expect(loadEditorFont()).toBe(18);
  });
});

describe("applyUiZoom fora do Tauri (QA/testes)", () => {
  it("cai no CSS zoom do root, com contra-zoom do editor, e o layout compensa o fator", async () => {
    await applyUiZoom(1.25);
    const root = document.documentElement;
    expect((root.style as unknown as Record<string, string>).zoom).toBe("1.25");
    expect(root.style.getPropertyValue("--editor-unzoom")).toBe("0.8");
    expect(cssZoomFactor(1.25)).toBe(1.25);
    await applyUiZoom(1);
  });
});
