/* ============================================================
   PhotoChange — HEIC / HEIF 解码（ES module）
   iPhone 照片浏览器多半不能直接解码：按需启动自托管的 libheif worker，
   解码后转成 JPG Blob，单图、批量预览、批量导出走同一入口。
   worker 必须是同源独立文件：页面 CSP 禁止 blob: worker 与 eval，
   heic2any 原包两者都用，会被直接拦截。独立文件不继承页面 CSP，
   因此无需给整页放宽策略。
   ============================================================ */
const WORKER_URL = "./vendor/heic2any.worker.js";

let worker = null;
let nextId = 1;
const pending = new Map(); /* id → { resolve, reject } */

function getWorker() {
  if (worker) return worker;
  worker = new Worker(WORKER_URL);
  worker.onmessage = function (e) {
    var job = pending.get(e.data.id);
    if (!job) return;
    pending.delete(e.data.id);
    var img = e.data.imageDataArr && e.data.imageDataArr[0];
    if (e.data.error || !img) job.reject(new Error("HEIC 解码失败，文件可能已损坏或格式不受支持"));
    else job.resolve(img);
  };
  /* 脚本加载失败或 worker 崩溃：所有等待中的任务一并失败，下次重新创建 */
  worker.onerror = function () {
    worker.terminate();
    worker = null;
    pending.forEach(function (job) { job.reject(new Error("HEIC 解码组件出错，请检查网络后重试")); });
    pending.clear();
  };
  return worker;
}

function decode(buffer) {
  return new Promise(function (resolve, reject) {
    var id = nextId++;
    pending.set(id, { resolve: resolve, reject: reject });
    getWorker().postMessage({ id: id, buffer: buffer }, [buffer]);
  });
}

function isHeic(file) {
  return file.type === "image/heic" || file.type === "image/heif" || /\.hei[cf]$/i.test(file.name || "");
}

/* 返回浏览器可直接解码的 Blob：HEIC 转 JPG，其余格式原样返回 */
export async function toDecodable(file) {
  if (!isHeic(file)) return file;
  var img = await decode(await file.arrayBuffer());
  var cv = document.createElement("canvas");
  cv.width = img.width; cv.height = img.height;
  cv.getContext("2d").putImageData(img, 0, 0);
  var blob = await new Promise(function (res) { cv.toBlob(res, "image/jpeg", 0.92); });
  if (!blob) throw new Error("HEIC 转换失败");
  return blob;
}
