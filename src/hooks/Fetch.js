import { useEffect, useState, useCallback } from "react";

/**
 * 自定义异步操作封装 Hook，管理数据、加载态及错误状态
 */
export const useAsync = () => {
  const [data, setData] = useState(null); // 执行成功返回的数据
  const [loading, setLoading] = useState(false); // 加载状态标识
  const [error, setError] = useState(null); // 错误消息

  // 触发异步执行的入口函数
  const execute = useCallback(async (fn, ...args) => {
    if (!fn) {
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fn(...args);
      setData(res);
      setLoading(false);
      return res;
    } catch (err) {
      setError(err?.message || "An unknown error occurred");
      setLoading(false);
      // throw err;
    }
  }, []);

  // 重置状态
  const reset = useCallback(() => {
    setData(null);
    setLoading(false);
    setError(null);
  }, []);

  return { data, loading, error, execute, reset };
};

// useAsyncNow 還沒有結果的樣子
const NO_RESULT = { fn: null, arg: undefined, data: null, error: null };

/**
 * 立即执行异步任务的 Hook
 * @param {function} fn 异步函数
 * @param {*} arg 传入参数
 * @returns {{data: *, loading: boolean, error: string|null, retry: () => void}} retry：失敗後再送一次同樣的查詢，
 *   只給使用者自己按；還在查、或已經查到時按了沒有作用，連按也只送一次
 */
export const useAsyncNow = (fn, arg) => {
  // 結果連同它是哪一次查詢（fn、arg）一起存：換字後不會先拿上一個字的結果渲染一次，
  // 比較慢回來的舊查詢也蓋不掉新的結果（翻譯框開著連查好幾個字時，標題、收藏、複製都要對得上目前的字）。
  // retries 是重試過幾次：加一就重新執行下面的 effect
  const [result, setResult] = useState({ ...NO_RESULT, retries: 0 });
  const { retries } = result;

  useEffect(() => {
    if (!fn) {
      return;
    }

    let ignore = false;
    (async () => {
      try {
        const data = await fn(arg);
        if (!ignore) {
          setResult({ fn, arg, data, error: null, retries });
        }
      } catch (err) {
        if (!ignore) {
          setResult({
            fn,
            arg,
            data: null,
            error: err?.message || "An unknown error occurred",
            retries,
          });
        }
      }
    })();

    return () => {
      ignore = true;
    };
  }, [fn, arg, retries]);

  const retry = useCallback(() => {
    // 清掉這一次的錯誤（畫面馬上變回載入中）並加一次；不是「這次查詢失敗了」就不動
    setResult((current) =>
      current.error !== null && current.fn === fn && Object.is(current.arg, arg)
        ? { ...NO_RESULT, retries: current.retries + 1 }
        : current
    );
  }, [fn, arg]);

  if (!fn) {
    return { data: null, loading: false, error: null, retry };
  }
  if (result.fn !== fn || !Object.is(result.arg, arg)) {
    return { data: null, loading: true, error: null, retry };
  }
  return { data: result.data, loading: false, error: result.error, retry };
};

/**
 * 通用的 fetch 网络请求封装 Hook
 */
export const useFetch = () => {
  const { execute, ...asyncState } = useAsync();

  // 内部默认的请求器实现，负责处理响应 HTTP 状态及 Content-Type 识别
  const requester = useCallback(async (url, options) => {
    // 🔒 不附 Cookie，理由見 libs/request.js 的 fetchPatcher
    const response = await fetch(url, { ...options, credentials: "omit" });
    // 请求失败时抛出详细 Error
    if (!response.ok) {
      const errorInfo = await response.text();
      throw new Error(
        `Request failed: ${response.status} ${response.statusText} - ${errorInfo}`
      );
    }
    // 204 No Content 返回空
    if (response.status === 204) {
      return null;
    }

    // 自动解析 JSON
    if (response.headers.get("Content-Type")?.includes("json")) {
      return response.json();
    }

    return response.text();
  }, []);

  // GET 请求封装
  const get = useCallback(
    async (url, options = {}) => {
      try {
        const result = await execute(requester, url, {
          ...options,
          method: "GET",
        });
        return result;
      } catch (err) {
        return null;
      }
    },
    [execute, requester]
  );

  // POST 请求封装
  const post = useCallback(
    async (url, body, options = {}) => {
      try {
        const result = await execute(requester, url, {
          ...options,
          method: "POST",
          headers: { "Content-Type": "application/json", ...options.headers },
          body: JSON.stringify(body),
        });
        return result;
      } catch (err) {
        return null;
      }
    },
    [execute, requester]
  );

  // PUT 请求封装
  const put = useCallback(
    async (url, body, options = {}) => {
      try {
        const result = await execute(requester, url, {
          ...options,
          method: "PUT",
          headers: { "Content-Type": "application/json", ...options.headers },
          body: JSON.stringify(body),
        });
        return result;
      } catch (err) {
        return null;
      }
    },
    [execute, requester]
  );

  // DELETE 请求封装
  const del = useCallback(
    async (url, options = {}) => {
      try {
        const result = await execute(requester, url, {
          ...options,
          method: "DELETE",
        });
        return result;
      } catch (err) {
        return null;
      }
    },
    [execute, requester]
  );

  return {
    ...asyncState,
    get,
    post,
    put,
    del,
  };
};

/**
 * 立即对 URL 发起 GET 请求的快捷 Hook
 * @param {string} url 目标请求 URL
 */
export const useGet = (url) => {
  const { get, ...fetchState } = useFetch();

  // REVIEW: 同样没有处理竞态条件。在 url 频繁变化时，较晚返回的响应可能覆盖较早返回的最新响应。
  useEffect(() => {
    if (url) get(url);
  }, [url, get]);

  return { ...fetchState };
};
