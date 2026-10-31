import ShadowDomManager from "./shadowDomManager";
import { publishInnerAction } from "./innerChannel";
import { APP_CONSTS, MSG_POPUP_TOGGLE } from "../config";
import Action from "../views/Action";

/**
 * 网页内交互面板（Popup Panel / Action Menu）管理器
 * 负责在 Shadow DOM 隔离环境中挂载及管理 Action 控制面板的显示、隐藏和事件触发。
 */
export class PopupManager extends ShadowDomManager {
  /**
   * 构造函数
   * @param {object} params
   * @param {Translator} params.translator - 翻译控制核心对象
   * @param {Function} params.processActions - 动作执行处理器
   */
  constructor({ translator, processActions }) {
    super({
      id: APP_CONSTS.popupID,
      className: "notranslate",
      reactComponent: Action,
      props: { translator, processActions },
    });
  }

  /**
   * 切换弹出面板显示隐藏状态
   * 如果当前已经可见，则透過內部通道通知内层组件切換（網頁碰不到這個通道）；否则直接执行 DOM 挂载显示
   * @param {object} [props] - 可选的属性更新
   */
  toggle(props) {
    if (this.isVisible) {
      publishInnerAction({ action: MSG_POPUP_TOGGLE });
    } else {
      this.show(props || this._props);
    }
  }
}
