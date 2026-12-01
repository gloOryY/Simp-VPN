import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LoadingScreen } from "../src/components/loading-video";

test("loading screen contains only the accessible looping video", () => {
  const markup = renderToStaticMarkup(createElement(LoadingScreen, { fullScreen: true }));
  assert.match(markup, /video-only-loader-full/);
  assert.match(markup, /role="status"/);
  assert.match(markup, /Загружаем приложение/);
  assert.match(markup, /<video/);
  assert.match(markup, /src="\/media\/loading\.mp4"/);
  assert.match(markup, /loop=""/);
  assert.match(markup, /muted=""/);
  assert.doesNotMatch(markup, /app-icon|spinner|video-loader-caption/);
});
