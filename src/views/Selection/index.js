import TranBtn from "./TranBtn";
import TranBox from "./TranBox";
import useTranBoxState from "../../hooks/useTranBoxState";
import useSelectionController from "../../hooks/useSelectionController";
import useTranboxShortcuts from "../../hooks/useTranboxShortcuts";

/**
 * 划词翻译交互整体入口组件
 *
 * @param {Object} props
 * @param {string} props.contextMenuType - 浏览器右键菜单的类型/配置
 * @param {Object} props.tranboxSetting - 划词翻译框的相关设置项
 * @param {Array} props.transApis - 启用的翻译 API 配置列表
 * @param {string} props.uiLang - 当前扩展所用的 UI 本地化语言
 * @param {Object} props.langDetector - 语种检测器的状态配置项
 */
export default function Selection({
  contextMenuType,
  tranboxSetting,
  transApis,
  prompts,
  uiLang,
  langDetector,
}) {
  // 1. 初始化并管理划词翻译框（TranBox）的各种展示和交互状态（如宽高、位置、极简模式、点击外部关闭等）
  const {
    boxSize,
    setBoxSize,
    getPreferredBoxSize,
    boxPosition,
    setBoxPosition,
    isOwnPlace,
    boxPlacement,
    setBoxPlacement,
    shownBox,
    moveBox,
    resizeBox,
    simpleStyle,
    setSimpleStyle,
    hideClickAway,
    setHideClickAway,
    followSelection,
    setFollowSelection,
    boxOffsetX,
    boxOffsetY,
  } = useTranBoxState(tranboxSetting);

  // 2. 初始化并绑定全局鼠标划词选区监听器，控制翻译按钮和翻译面板的定位、显示与隐藏
  const {
    showBox,
    setShowBox,
    openedAt,
    boxAutoFocus,
    showBtn,
    text,
    setText,
    draftText,
    textContext,
    position,
    handleOpenTranbox,
    handleToggleTranbox,
    hasNewSelection,
    btnEvent,
  } = useSelectionController({
    tranboxSetting,
    followSelection,
    boxOffsetX,
    boxOffsetY,
    boxSize,
    setBoxSize,
    getPreferredBoxSize,
    boxPosition,
    setBoxPosition,
    isOwnPlace,
    boxPlacement,
    setBoxPlacement,
    hideClickAway,
  });

  // 3. 劃詞翻譯框的快捷操作：框開著時按 Esc 關閉、擴充功能快捷鍵開啟或收起、油猴腳本選單開啟
  useTranboxShortcuts({
    showBox,
    setShowBox,
    handleOpenTranbox,
    handleToggleTranbox,
    hasNewSelection,
    contextMenuType,
    uiLang,
  });

  return (
    <>
      {/* 渲染可拖拽拉伸的划词翻译面板 */}
      {
        <TranBox
          showBox={showBox}
          openedAt={openedAt}
          autoFocus={boxAutoFocus}
          text={text}
          setText={setText}
          draft={draftText}
          boxSize={boxSize}
          boxPosition={shownBox.position}
          boxMaxHeight={shownBox.maxHeight}
          boxHeightLimit={boxPlacement?.maxHeight}
          boxTight={shownBox.tight}
          onMoveBox={moveBox}
          onResizeBox={resizeBox}
          tranboxSetting={tranboxSetting}
          transApis={transApis}
          prompts={prompts}
          setShowBox={setShowBox}
          simpleStyle={simpleStyle}
          setSimpleStyle={setSimpleStyle}
          hideClickAway={hideClickAway}
          setHideClickAway={setHideClickAway}
          followSelection={followSelection}
          setFollowSelection={setFollowSelection}
          // extStyles={extStyles}
          langDetector={langDetector}
          selectionContext={textContext}
        />
      }

      {/* 当有划词选区时，在选区旁渲染悬浮的蓝色翻译触发按钮 */}
      {showBtn && (
        <TranBtn
          position={position}
          btnOffsetX={tranboxSetting.btnOffsetX}
          btnOffsetY={tranboxSetting.btnOffsetY}
          btnEvent={btnEvent}
          uiLang={uiLang}
          onTrigger={(e) => {
            e.stopPropagation();
            // 用鍵盤按的（Tab 到按鈕再按 Enter 或空白鍵）才把焦點移進翻譯框
            handleOpenTranbox(undefined, { focus: e?.type === "keydown" });
          }}
        />
      )}
    </>
  );
}
