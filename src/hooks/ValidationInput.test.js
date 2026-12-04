import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import ValidationInput from "./ValidationInput";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("./I18n", () => ({
  useI18n: () => (key) => key,
}));

function renderInput(props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onChange = jest.fn();
  act(() => {
    root.render(
      <ValidationInput
        name="httpTimeout"
        label="timeout"
        value={30}
        min={5}
        max={300}
        helperText="normal help"
        onChange={onChange}
        {...props}
      />
    );
  });
  const input = container.querySelector("input");
  const type = (value) => {
    act(() => {
      Simulate.change(input, { target: { value } });
    });
    act(() => {
      Simulate.blur(input);
    });
  };
  return {
    container,
    input,
    type,
    onChange,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("ValidationInput", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("an emptied field goes back to the old value instead of saving the minimum", () => {
    const view = renderInput();
    view.type("");

    expect(view.onChange).not.toHaveBeenCalled();
    expect(view.input.value).toBe("30");
    view.unmount();
  });

  test("an out-of-range number is clamped and the user is told", () => {
    const view = renderInput();
    view.type("1");

    expect(view.onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { name: "httpTimeout", value: 5 },
      })
    );
    expect(view.container.textContent).toContain("number_clamped");
    expect(view.container.textContent).not.toContain("normal help");
    view.unmount();
  });

  test("a valid number is saved as typed and keeps the normal help text", () => {
    const view = renderInput();
    view.type("60");

    expect(view.onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { name: "httpTimeout", value: 60 },
      })
    );
    expect(view.container.textContent).toContain("normal help");
    view.unmount();
  });

  test("the notice goes away once the user edits again", () => {
    const view = renderInput();
    view.type("9999");
    expect(view.container.textContent).toContain("number_clamped");

    act(() => {
      Simulate.change(view.input, { target: { value: "120" } });
    });
    expect(view.container.textContent).not.toContain("number_clamped");
    view.unmount();
  });
});
