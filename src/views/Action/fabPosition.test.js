import {
  getEdgePosition,
  getNearestEdge,
  getSavedFabPosition,
} from "./fabPosition";

const SIZE = 44;
const BOX = { width: SIZE, height: SIZE, windowWidth: 1000, windowHeight: 800 };

describe("getNearestEdge：放開之後貼到最近的一邊", () => {
  test.each([
    ["left", 100, 400],
    ["right", 900, 400],
    ["top", 500, 30],
    ["bottom", 500, 720],
  ])("%s", (edge, x, y) => {
    expect(getNearestEdge({ ...BOX, x, y })).toBe(edge);
  });

  test("拖到畫面外一半時，以超出的那一邊為準", () => {
    expect(getNearestEdge({ ...BOX, x: -22, y: 0 })).toBe("left");
    expect(getNearestEdge({ ...BOX, x: 978, y: 756 })).toBe("right");
  });
});

describe("getEdgePosition：貼著邊的座標", () => {
  test.each([
    ["left", { x: -22, y: 300 }, { x: 0, y: 300 }],
    ["right", { x: 978, y: 300 }, { x: 956, y: 300 }],
    ["top", { x: 200, y: -22 }, { x: 200, y: 0 }],
    ["bottom", { x: 200, y: 778 }, { x: 200, y: 756 }],
  ])("%s：收起時露出半顆，展開時貼齊", (edge, collapsed, expanded) => {
    const box = { ...BOX, edge, x: 200, y: 300 };
    expect(getEdgePosition(box)).toEqual(collapsed);
    expect(getEdgePosition({ ...box, expanded: true })).toEqual(expanded);
  });

  test("鍵盤聚焦時四邊都往內收，焦點環不會被切掉", () => {
    const box = { ...BOX, x: 0, y: 0, expanded: true, inset: 6 };
    expect(getEdgePosition({ ...box, edge: "left" })).toEqual({ x: 6, y: 6 });
    expect(getEdgePosition({ ...box, edge: "right", y: 800 })).toEqual({
      x: 950,
      y: 750,
    });
  });

  test("沿著邊的那一軸收在畫面裡，整顆看得到", () => {
    expect(getEdgePosition({ ...BOX, edge: "left", x: 0, y: 5000 })).toEqual({
      x: -22,
      y: 756,
    });
    expect(getEdgePosition({ ...BOX, edge: "top", x: 5000, y: 0 })).toEqual({
      x: 956,
      y: -22,
    });
  });

  test("視窗比懸浮球還小時貼齊左上角，不會算出負的位置", () => {
    expect(
      getEdgePosition({
        ...BOX,
        windowWidth: 30,
        windowHeight: 20,
        edge: "left",
        x: 0,
        y: 10,
      })
    ).toEqual({ x: -22, y: 0 });
  });
});

describe("getSavedFabPosition：把存下來的位置換成現在這個視窗裡的座標", () => {
  const at = (saved, windowWidth, windowHeight) =>
    getSavedFabPosition({ saved, size: SIZE, windowWidth, windowHeight });

  // 在 1000×800 的視窗裡拖到某個地方時存的內容
  const savedAt = (x, y) => ({ x, y, rx: x / 1000, ry: y / 800 });

  test.each([
    ["左邊", savedAt(-22, 756), "left"],
    ["右邊、靠近下緣", savedAt(978, 756), "right"],
    ["上緣、靠近右邊", savedAt(956, -22), "top"],
    ["下緣、靠近左邊", savedAt(3, 778), "bottom"],
    ["下緣、貼著左邊的角落（座標與比例都是 0）", savedAt(0, 778), "bottom"],
    ["右邊、貼著上緣的角落", savedAt(978, 0), "right"],
  ])("%s：在各種大小的視窗裡都還是貼著同一邊", (_, saved, edge) => {
    [
      [1000, 800],
      [360, 320],
      [2560, 300],
      [500, 1400],
      [3840, 2100],
    ].forEach(([w, h]) => expect(at(saved, w, h).edge).toBe(edge));
  });

  test("有比例時用比例換算座標", () => {
    expect(at(savedAt(978, 300), 500, 400)).toEqual({
      x: 489,
      y: 150,
      edge: "right",
    });
  });

  test.each([
    ["左邊", { x: -22, y: 700 }, "left"],
    ["更早的版本存成展開時的座標", { x: 0, y: 700 }, "left"],
    ["上緣", { x: 700, y: -22 }, "top"],
    ["右邊", { x: 1278, y: 278 }, "right"],
  ])("舊版只存了 px，貼在%s：照原樣用，換了視窗也不換邊", (_, saved, edge) => {
    [
      [1300, 850],
      [520, 600],
      [1900, 1000],
    ].forEach(([w, h]) => expect(at(saved, w, h)).toEqual({ ...saved, edge }));
  });

  test.each([
    ["空的", {}],
    ["沒有設定", undefined],
    ["存壞的", { x: null, y: null, rx: null, ry: null }],
    ["不是數字", { x: "a", y: "b", rx: 0.5, ry: 0.5 }],
  ])("%s：貼在左邊、上下置中", (_, saved) => {
    expect(at(saved, 1000, 800)).toEqual({ x: -22, y: 400, edge: "left" });
  });

  test("比例存壞了就退回用 px", () => {
    expect(at({ x: -22, y: 300, rx: null, ry: null }, 1000, 800)).toEqual({
      x: -22,
      y: 300,
      edge: "left",
    });
  });
});
