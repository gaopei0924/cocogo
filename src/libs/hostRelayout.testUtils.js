/* eslint-env jest */
/**
 * 測試用：假的版面監看（createHostRelayout 在閱讀器的章節 iframe 裡回傳的那一個）。
 * 用的測試要自己 jest.mock("./hostRelayout")，再讓 createHostRelayout 回傳它。
 */
export const fakeHostRelayout = (overrides = {}) => ({
  beforeChange: jest.fn(),
  schedule: jest.fn(),
  pageMoving: jest.fn(),
  pageStopped: jest.fn(),
  stop: jest.fn(),
  ...overrides,
});
