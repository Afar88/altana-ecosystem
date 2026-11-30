import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { validateSvg } from "../scripts/lib/validate.mjs";
import { GOOD_SVG, assertCopy } from "./helpers.mjs";

const svg = (inner, attributes = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"') => `<svg ${attributes}>${inner}</svg>`;

const expectFails = (text, hint) => {
  const problems = validateSvg(text);
  for (const p of problems) assertCopy(`${p.message} ${p.fix}`);
  assert.ok(
    problems.some((p) => `${p.message} ${p.fix}`.includes(hint)),
    `expected a problem mentioning "${hint}", got ${JSON.stringify(problems, null, 2)}`,
  );
};

describe("validateSvg", () => {
  it("passes a plain logo", () => {
    assert.deepEqual(validateSvg(GOOD_SVG), []);
  });

  it("passes every SVG logo in the repo", () => {
    for (const name of fs.readdirSync(new URL("../logos/", import.meta.url)).filter((file) => file.endsWith(".svg"))) {
      assert.deepEqual(validateSvg(fs.readFileSync(new URL(`../logos/${name}`, import.meta.url), "utf8")), [], name);
    }
  });

  it("allows an XML declaration, comments, whitespace and a plain DOCTYPE before the root", () => {
    const text = `﻿<?xml version="1.0" encoding="UTF-8"?>\n<!-- Generator: a design tool -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n  ${GOOD_SVG}`;
    assert.deepEqual(validateSvg(text), []);
  });

  it("allows local references: fragments, gradients and embedded images", () => {
    const inner =
      '<defs><linearGradient id="g"><stop offset="0" stop-color="#000"/></linearGradient><path id="p" d="M0 0h8v8z"/></defs>' +
      '<rect width="64" height="64" fill="url(#g)" style="fill: url(\'#g\')"/>' +
      '<use href="#p"/><use xlink:href="#p"/>' +
      '<image href="data:image/png;base64,iVBORw0KGgo=" width="8" height="8"/>';
    assert.deepEqual(validateSvg(svg(inner, 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 64 64"')), []);
  });

  it("rejects files over 100 KB", () => {
    expectFails(svg(`<!--${"x".repeat(100 * 1024)}-->`), "100 KB or smaller");
  });

  it("uses the real size when only part of a file was read", () => {
    const problems = validateSvg(GOOD_SVG, { bytes: 300 * 1024 });
    assert.ok(problems.some((p) => p.message === "The logo is 300 KB."));
  });

  it("needs <svg> as the root element", () => {
    expectFails("<html><svg viewBox=\"0 0 1 1\"></svg></html>", "first element is `<svg>`");
    expectFails("", "first element is `<svg>`");
    expectFails('<?xml-stylesheet href="https://evil.example/a.css"?>' + GOOD_SVG, "first element is `<svg>`");
  });

  it("needs a viewBox on the root", () => {
    expectFails('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"></svg>', "viewBox");
    expectFails('<svg viewBox="0 0 64"></svg>', "viewBox");
    expectFails('<svg width="1"><svg viewBox="0 0 1 1"/></svg>', "viewBox");
  });

  it("rejects XML entities", () => {
    expectFails('<!DOCTYPE svg [<!ENTITY a "aaaa">]>' + GOOD_SVG, "`<!ENTITY>`");
  });

  for (const element of ["script", "foreignObject", "iframe", "embed", "object"]) {
    it(`rejects <${element}>`, () => {
      expectFails(svg(`<${element}></${element}>`), `\`<${element}>\``);
    });
  }

  it("rejects banned elements with a namespace prefix or in uppercase", () => {
    expectFails(svg('<svg:script xmlns:svg="http://www.w3.org/2000/svg">alert(1)</svg:script>'), "`<script>`");
    expectFails(svg("<SCRIPT>alert(1)</SCRIPT>"), "`<script>`");
  });

  it("rejects event attributes", () => {
    expectFails(svg("", 'viewBox="0 0 1 1" onload="alert(1)"'), "`onload`");
    expectFails(svg('<rect width="1" height="1" onclick="x()"/>'), "`onclick`");
    expectFails('<svg/onload=alert(1) viewBox="0 0 1 1"></svg>', "`onload`");
    expectFails(svg('<rect a="1"onmouseover="x()"/>'), "`onload`");
  });

  it("rejects links that leave the file", () => {
    expectFails(svg('<a href="https://evil.example"><rect width="1" height="1"/></a>'), "links to `https://evil.example`");
    expectFails(svg('<image xlink:href="http://tracker.example/pixel.png"/>'), "links to");
    expectFails(svg('<image x:href="//evil.example/a.png" xmlns:x="http://www.w3.org/1999/xlink"/>'), "links to");
    expectFails(svg("<a href=javascript:alert(1)>x</a>"), "links to");
  });

  it("rejects javascript: links however they are written", () => {
    expectFails(svg('<a href="&#106;avascript:alert(1)">x</a>'), "links to");
    expectFails(svg('<a href=" javascript:alert(1)">x</a>'), "links to");
    expectFails(svg('<set attributeName="href" to="javascript:alert(1)"/>'), "`javascript:`");
  });

  it("rejects animations of links and event attributes", () => {
    expectFails(svg('<a><animate attributeName="xlink:href" values="#a;#b"/></a>'), "Remove the animation");
  });

  it("rejects data URIs in <use>", () => {
    expectFails(svg('<use href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=#x"/>'), "`<use>`");
  });

  it("rejects outside CSS", () => {
    expectFails(svg('<style>@import url("https://evil.example/a.css");</style>'), "`@import`");
    expectFails(svg('<rect style="fill: url(https://tracker.example/a.png)"/>'), "from outside the file");
  });
});
