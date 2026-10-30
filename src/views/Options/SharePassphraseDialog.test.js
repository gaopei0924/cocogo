/**
 * 分享密碼對話框：可用 Enter 送出（表單 submit）、對輔助技術有名稱與說明，
 * 兩次輸入只差在 Unicode 寫法（NFC／NFD、全形／半形）時視為同一組密碼。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import SharePassphraseDialog, {
  SHARE_DIALOG_CREATE,
  SHARE_DIALOG_UNLOCK,
} from "./SharePassphraseDialog";
import { ShareStringError } from "../../libs/shareString";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

// config 會讀取 LogLevel，替身要一併提供
jest.mock("../../libs/log", () => ({
  kissLog: jest.fn(),
  LogLevel: { INFO: { value: 1 } },
}));

const PASSPHRASE = "a long share passphrase";

let container;
let root;

function renderDialog(props) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <SharePassphraseDialog
        onClose={jest.fn()}
        onSubmit={jest.fn()}
        {...props}
      />
    );
  });
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const dialog = () => document.querySelector('[role="dialog"]');
// 表單可能就是對話框本身（Paper 以 form 呈現），也可能包在裡面
const form = () => dialog().closest("form") || dialog().querySelector("form");
const passwordInputs = () => [
  ...dialog().querySelectorAll('input[type="password"]'),
];

const typeInto = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  ).set;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

// 在欄位中按 Enter 時，瀏覽器會對所屬表單做隱式送出；jsdom 沒有實作，直接觸發 submit
const pressEnterToSubmit = async () => {
  await act(async () => {
    form().dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
  });
};

describe("SharePassphraseDialog", () => {
  test("is named and described by its title and explanation", () => {
    renderDialog({ mode: SHARE_DIALOG_UNLOCK });

    const labelledBy = dialog().getAttribute("aria-labelledby");
    const describedBy = dialog().getAttribute("aria-describedby");
    expect(labelledBy).toBeTruthy();
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(labelledBy).textContent).toBe(
      "share_passphrase_unlock_title"
    );
    expect(document.getElementById(describedBy).textContent).toBe(
      "share_passphrase_unlock_desc"
    );
  });

  test("the fields sit in a form whose submit button is the main action", () => {
    renderDialog({ mode: SHARE_DIALOG_CREATE });

    const submit = form().querySelector('button[type="submit"]');
    expect(submit.textContent).toBe("share_string_copy_action");
    passwordInputs().forEach((input) => {
      expect(form().contains(input)).toBe(true);
    });
    // 取消鈕不能是 submit，否則按 Enter 會變成取消
    const cancel = [...dialog().querySelectorAll("button")].find(
      (button) => button.textContent === "cancel"
    );
    expect(cancel.getAttribute("type")).toBe("button");
  });

  test("pressing Enter unlocks with the typed passphrase", async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    renderDialog({ mode: SHARE_DIALOG_UNLOCK, onSubmit });

    typeInto(passwordInputs()[0], PASSPHRASE);
    await pressEnterToSubmit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(PASSPHRASE);
  });

  test("pressing Enter while a submission is running does not submit twice", async () => {
    let finish;
    const onSubmit = jest.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    renderDialog({ mode: SHARE_DIALOG_UNLOCK, onSubmit });
    typeInto(passwordInputs()[0], PASSPHRASE);

    await pressEnterToSubmit();
    await pressEnterToSubmit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  test("the create form still validates on Enter", async () => {
    const onSubmit = jest.fn();
    renderDialog({ mode: SHARE_DIALOG_CREATE, onSubmit });
    const [passphrase, confirmation] = passwordInputs();

    typeInto(passphrase, PASSPHRASE);
    typeInto(confirmation, `${PASSPHRASE}!`);
    await pressEnterToSubmit();

    expect(dialog().textContent).toContain("share_passphrase_mismatch");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test("two spellings of the same passphrase (NFC / NFD) count as a match", async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    renderDialog({ mode: SHARE_DIALOG_CREATE, onSubmit });
    const [passphrase, confirmation] = passwordInputs();
    const nfc = "crème brûlée café".normalize("NFC");

    typeInto(passphrase, nfc);
    typeInto(confirmation, nfc.normalize("NFD"));
    await pressEnterToSubmit();

    expect(dialog().textContent).not.toContain("share_passphrase_mismatch");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test("the minimum length is counted after normalization", async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    renderDialog({ mode: SHARE_DIALOG_CREATE, onSubmit });
    const [passphrase, confirmation] = passwordInputs();
    // 連字（U+FB01～U+FB04）正規化後會展開：原本 7 個字元 → 13 個字元
    const ligatures = "\ufb01\ufb02\ufb03\ufb04 ox";

    typeInto(passphrase, ligatures);
    typeInto(confirmation, ligatures);
    await pressEnterToSubmit();

    expect(dialog().textContent).not.toContain("share_passphrase_too_short");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test("the create form explains the passphrase rules next to the first field", () => {
    renderDialog({ mode: SHARE_DIALOG_CREATE });
    const [passphrase] = passwordInputs();

    const describedBy = passphrase.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy).textContent).toBe(
      "share_passphrase_requirements"
    );
  });

  test("a passphrase shorter than 12 characters is refused", async () => {
    const onSubmit = jest.fn();
    renderDialog({ mode: SHARE_DIALOG_CREATE, onSubmit });
    const [passphrase, confirmation] = passwordInputs();

    typeInto(passphrase, "Tr0ub4dor&3");
    typeInto(confirmation, "Tr0ub4dor&3");
    await pressEnterToSubmit();

    expect(dialog().textContent).toContain("share_passphrase_too_short");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test("a long but obviously weak passphrase is refused", async () => {
    const onSubmit = jest.fn();
    renderDialog({ mode: SHARE_DIALOG_CREATE, onSubmit });
    const [passphrase, confirmation] = passwordInputs();

    typeInto(passphrase, "Password1234");
    typeInto(confirmation, "Password1234");
    await pressEnterToSubmit();

    expect(dialog().textContent).toContain("share_passphrase_too_weak");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test("a too-weak error from encoding shows the weak-passphrase message", async () => {
    const onSubmit = jest
      .fn()
      .mockRejectedValue(new ShareStringError("passphrase_too_weak"));
    renderDialog({ mode: SHARE_DIALOG_CREATE, onSubmit });
    const [passphrase, confirmation] = passwordInputs();

    typeInto(passphrase, PASSPHRASE);
    typeInto(confirmation, PASSPHRASE);
    await pressEnterToSubmit();

    expect(dialog().textContent).toContain("share_passphrase_too_weak");
  });

  // 舊版只要求 8 個字元：用短密碼產生的舊字串仍要能解開，解鎖時不套用新規則
  test("unlocking accepts a short passphrase from an older share string", async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    renderDialog({ mode: SHARE_DIALOG_UNLOCK, onSubmit });

    typeInto(passwordInputs()[0], "12345678");
    await pressEnterToSubmit();

    expect(onSubmit).toHaveBeenCalledWith("12345678");
    expect(dialog().textContent).not.toContain("share_passphrase_requirements");
  });
});
