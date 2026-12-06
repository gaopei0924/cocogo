import { STOKEY_WORDS, KV_WORDS_KEY } from "../config";
import { useCallback, useMemo } from "react";
import { useStorage } from "./Storage";
import { debounceSyncMeta } from "../libs/storage";

const DEFAULT_FAVWORDS = {};

// 用 hasOwnProperty 判斷：words[word] 會把 constructor、toString 這類字當成「已收藏」，永遠收藏不了
const hasWord = (words, word) =>
  Object.prototype.hasOwnProperty.call(words || {}, word);

/**
 * 生词本管理的自定义 Hook，支持生词的收藏、取消收藏、批量合并与清空
 */
export function useFavWords() {
  // 通过 useStorage 获取生词本数据并返回保存函数。
  // 一律用 saveFresh（先讀儲存裡最新的單字再改）：翻譯框的愛心、設定頁的單字清單都可能開了很久，
  // 直接把手上那一份寫回去，會弄丟這段時間在別的分頁、別的章節收藏的單字
  const { data: favWords, saveFresh: saveWords } = useStorage(
    STOKEY_WORDS,
    DEFAULT_FAVWORDS,
    KV_WORDS_KEY
  );

  // 包装保存生词本数据的方法，在保存后自动触发防抖云同步 (WebDAV 等)。
  // 真的寫入了才更新同步時間；回傳的 Promise 表示有沒有寫入
  const save = useCallback(
    (objOrFn) =>
      saveWords(objOrFn).then((changed) => {
        if (changed) {
          debounceSyncMeta(KV_WORDS_KEY);
        }
        return changed;
      }),
    [saveWords]
  );

  /**
   * 收藏或取消收藏某个单词的开关函数
   * @param {string} word 目标单词
   * @param {number} timestamp 音频播放时间戳或页面时间戳
   * @param {string} phonetic 单词音标
   * @param {string} definition 单词释义
   * @param {Array} examples 单词例句
   */
  const toggleFav = useCallback(
    (word, timestamp = null, phonetic = "", definition = "", examples = []) => {
      // 使用者是照畫面上的愛心按的：顯示已收藏就是要取消，否則是要收藏。
      // 儲存裡最新的狀態已經是他要的結果時（別處先改了）就不動，不會反過來做成相反的事
      const wantSaved = !hasWord(favWords, word);
      return save((prev) => {
        if (hasWord(prev, word) === wantSaved) {
          return prev;
        }

        // 如果该单词不在生词本中，则将其加入生词本
        if (wantSaved) {
          // TODO: 除 word 外，其他属性（phonetic, definition, examples 等）暂无实际调用传入，后续可补充
          const wordData = {
            createdAt: Date.now(),
            timestamp,
            phonetic,
            definition,
            examples,
          };
          // 循环清理单词数据中的空值属性，减少存储体积
          Object.keys(wordData).forEach((key) => {
            if (
              wordData[key] === null ||
              wordData[key] === undefined ||
              (Array.isArray(wordData[key]) && wordData[key].length === 0) ||
              (typeof wordData[key] === "string" && wordData[key].length === 0)
            ) {
              delete wordData[key];
            }
          });
          return { ...prev, [word]: wordData };
        }

        // 如果单词已经存在，则将其从生词本中删除
        const favs = { ...prev };
        delete favs[word];
        return favs;
      });
    },
    [save, favWords]
  );

  /**
   * 批量将多个单词合并入生词本中
   * @param {Array<string>} words 单词数组
   * @returns {Promise<{added: number, ok: boolean}>} added：真的新加入幾個字（原本就收藏的、重複的不算）；
   *   ok：寫入成功，或根本不需要寫入
   */
  const mergeWords = useCallback(
    async (words) => {
      // 在儲存裡最新的清單上算「新加入幾個」，匯入完才能如實告訴使用者。
      // 維持 null 表示連儲存都沒讀到（例如擴充功能重新載入後的舊分頁），算失敗
      let added = null;
      const changed = await save((prev) => {
        const fresh = [...new Set(words)].filter(
          (word) => !hasWord(prev, word)
        );
        added = fresh.length;
        // 同一次匯入的字用同一個收藏時間：「最新收藏在前」時這一批才會照字母排，不會因為差了幾毫秒變成檔案裡越後面的越前面
        const createdAt = Date.now();
        return {
          ...fresh.reduce((acc, key) => {
            acc[key] = { createdAt };
            return acc;
          }, {}),
          ...prev, // 保持原有的单词属性不被简单的批量数据覆盖
        };
      });
      return { added: added ?? 0, ok: changed || added === 0 };
    },
    [save]
  );

  /**
   * 從生詞本刪掉一個字（設定頁每個字旁邊的刪除鈕）。
   * 只刪不加：別處已經刪掉時什麼都不做，不會像 toggleFav 那樣反過來又收藏回去
   * @param {string} word
   * @returns {Promise<{removed: object|null, ok: boolean}>} removed：刪掉的那筆資料（給「復原」用），
   *   別處已經刪掉時是 null；ok：寫入成功，或根本不需要寫入（寫入失敗時畫面要告訴使用者，不能默默沒反應）
   */
  const removeWord = useCallback(
    async (word) => {
      // checked：有讀到儲存裡的清單。讀不到（例如擴充功能重新載入後的舊分頁）算失敗，不能當成「別處刪掉了」
      let checked = false;
      let removed = null;
      const changed = await save((prev) => {
        checked = true;
        if (!hasWord(prev, word)) {
          return prev;
        }
        removed = prev[word] || {};
        const favs = { ...prev };
        delete favs[word];
        return favs;
      });
      if (changed) {
        return { removed, ok: true };
      }
      return { removed: null, ok: checked && removed === null };
    },
    [save]
  );

  /**
   * 把剛刪掉的字連同原本的資料放回去（「復原」）。
   * 這段時間別處又收藏了同一個字時，保留別處那一筆
   * @param {string} word
   * @param {object} data 刪掉時的那筆資料
   * @returns {Promise<boolean>} 這個字現在有沒有在生詞本裡：放回去了，或別處已經又收藏了都算；
   *   false 表示寫入失敗
   */
  const restoreWord = useCallback(
    async (word, data) => {
      let present = false;
      const changed = await save((prev) => {
        if (hasWord(prev, word)) {
          present = true;
          return prev;
        }
        return { ...prev, [word]: data };
      });
      return changed || present;
    },
    [save]
  );

  // 清空生词本
  const clearWords = useCallback(() => save({}), [save]);

  // 将生词本对象转换为数组，并按照单词拼音字母排序缓存
  const favList = useMemo(
    () =>
      Object.entries(favWords || {}).sort((a, b) => a[0].localeCompare(b[0])),
    [favWords]
  );

  // 仅获取所有收藏单词的纯文本列表
  const wordList = useMemo(() => favList.map(([word]) => word), [favList]);

  return {
    favWords,
    favList,
    wordList,
    toggleFav,
    mergeWords,
    removeWord,
    restoreWord,
    clearWords,
  };
}
