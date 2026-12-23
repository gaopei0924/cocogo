import {
  clampPanelPosition,
  getPanelPosition,
  placePanel,
  rememberPanelPosition,
} from "./panelPosition";
import { APP_CONSTS } from "../../config";

const PANEL = { width: 360, height: 567 };
const FAB = 44;

const define = (target, name, value) =>
  Object.defineProperty(target, name, { configurable: true, value });

const setViewport = (width, height, contentWidth = width) => {
  define(document.documentElement, "clientWidth", contentWidth);
  define(window, "innerWidth", width);
  define(window, "innerHeight", height);
};

// 懸浮球畫在自己的 shadow root 裡；jsdom 不排版，位置由測試決定
const addFab = ({ left, top, size = FAB }) => {
  const host = document.createElement("div");
  host.id = APP_CONSTS.fabID;
  const button = document.createElement("button");
  button.getBoundingClientRect = () => ({
    left,
    top,
    width: size,
    height: size,
  });
  host.attachShadow({ mode: "open" }).appendChild(button);
  document.body.appendChild(host);
};

const covers = ({ x, y }, fab) =>
  x < fab.left + FAB &&
  x + PANEL.width > fab.left &&
  y < fab.top + FAB &&
  y + PANEL.height > fab.top;

const original = {
  innerWidth: window.innerWidth,
  innerHeight: window.innerHeight,
};

beforeEach(() => setViewport(1280, 800));

afterEach(() => {
  document.body.innerHTML = "";
  rememberPanelPosition(null);
  delete document.documentElement.clientWidth;
  define(window, "innerWidth", original.innerWidth);
  define(window, "innerHeight", original.innerHeight);
});

describe("面板開在懸浮球旁邊", () => {
  test("球在左半邊：開在右邊，離球 8px，上緣對齊球", () => {
    addFab({ left: 0, top: 100 });
    expect(getPanelPosition(PANEL)).toEqual({ x: 52, y: 100 });
  });

  test("球在右半邊：開在左邊，離球 8px", () => {
    addFab({ left: 1236, top: 100 });
    // 1236 - 8 - 360
    expect(getPanelPosition(PANEL)).toEqual({ x: 868, y: 100 });
  });

  test.each([
    ["左邊", { left: -22, top: 100 }, { x: 52, y: 100 }],
    ["右邊", { left: 1258, top: 100 }, { x: 868, y: 100 }],
  ])("球收在%s只露半顆時，照整顆伸出來的位置算", (_edge, fab, expected) => {
    addFab(fab);
    expect(getPanelPosition(PANEL)).toEqual(expected);
  });

  test("球貼著上緣或下緣：一樣看左右，上下收進視窗", () => {
    addFab({ left: 300, top: -22 });
    expect(getPanelPosition(PANEL)).toEqual({ x: 352, y: 8 });
    document.body.innerHTML = "";

    addFab({ left: 900, top: 778 });
    // 下面留 80px 給「隱藏原文」打開後多出來的那一列：800 - 8 - 567 - 80
    expect(getPanelPosition(PANEL)).toEqual({ x: 532, y: 145 });
  });

  test("預設位置（左邊、上下置中）：「隱藏原文」打開多一列，面板也不必往上移", () => {
    addFab({ left: 0, top: 400 });
    const position = getPanelPosition(PANEL);
    const grown = { ...PANEL, height: PANEL.height + 77 }; // 英文介面多最多
    expect(clampPanelPosition(position, grown)).toEqual(position);
  });

  test("視窗不夠高：從最上面開始，留 8px", () => {
    setViewport(1280, 480);
    addFab({ left: 0, top: 240 });
    expect(getPanelPosition({ width: 360, height: 464 })).toEqual({
      x: 52,
      y: 8,
    });
  });

  test("視窗太窄，左右放不下：上面或下面放得下就不壓到球", () => {
    setViewport(380, 900);
    const top = { left: 0, top: 0 };
    addFab(top);
    const below = getPanelPosition(PANEL);
    expect(below).toEqual({ x: 12, y: 52 });
    expect(covers(below, top)).toBe(false);
    document.body.innerHTML = "";

    const bottom = { left: 336, top: 856 };
    addFab(bottom);
    const above = getPanelPosition(PANEL);
    expect(above).toEqual({ x: 8, y: 281 });
    expect(covers(above, bottom)).toBe(false);
  });
});

describe("沒有懸浮球時開在右上角", () => {
  test("隱藏了懸浮球：離視窗邊 16px，不壓到捲軸", () => {
    setViewport(1280, 800, 1265);
    expect(getPanelPosition(PANEL)).toEqual({ x: 889, y: 16 });
  });

  test("懸浮球在，但是沒有畫出來（大小是 0）：也當成沒有", () => {
    addFab({ left: 0, top: 0, size: 0 });
    expect(getPanelPosition(PANEL)).toEqual({ x: 904, y: 16 });
  });
});

describe("拖過的位置", () => {
  test("拖過就用拖到的地方，忘記之後回到懸浮球旁邊", () => {
    addFab({ left: 0, top: 100 });
    rememberPanelPosition({ x: 700, y: 30 });
    expect(placePanel(PANEL)).toEqual({ x: 700, y: 30 });

    rememberPanelPosition(null);
    expect(placePanel(PANEL)).toEqual({ x: 52, y: 100 });
  });
});

describe("收進視窗", () => {
  test("本來就在裡面：原樣傳回", () => {
    expect(clampPanelPosition({ x: 500.5, y: 100 }, PANEL)).toEqual({
      x: 500.5,
      y: 100,
    });
  });

  test("沒有 doctype 的網頁：高度看視窗，不看整份文件", () => {
    define(document.documentElement, "clientHeight", 4568);
    expect(clampPanelPosition({ x: 60, y: 4000 }, PANEL)).toEqual({
      x: 60,
      y: 225,
    });
    delete document.documentElement.clientHeight;
  });

  test("視窗比面板小：貼齊左上角，至少看得到開頭", () => {
    setViewport(320, 400);
    expect(clampPanelPosition({ x: 100, y: 100 }, PANEL)).toEqual({
      x: 0,
      y: 0,
    });
  });
});
