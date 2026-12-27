/* ============================================================
   PhotoChange — 冒烟测试
   覆盖：启动自检 / 上传 / 裁剪坐标矩阵(旋转×镜像) / 免费额度
   / 目标体积导出 / 撤销 / BMP-ICO 编码器 / 格式联动 / 双屏切换
   ============================================================ */
const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");

/* 屏蔽数字字体等外链，保证测试封闭、快速、可离线跑 */
test.beforeEach(async ({ page }) => {
  await page.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
});

/* 每个用例独立起点：清空额度状态与 IndexedDB 会话后重新加载 */
async function freshPage(page) {
  await page.goto("/");
  await page.evaluate(async () => {
    localStorage.clear(); sessionStorage.clear();
    await new Promise((r) => {
      const d = indexedDB.deleteDatabase("photochange");
      d.onsuccess = d.onerror = d.onblocked = r;
    });
  });
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
}

/* 注入四象限测试图：位图左上红 / 右上绿 / 左下蓝 / 右下黄。
   等待 workingImage 恢复为 size×size（重复上传也准确） */
async function uploadQuad(page, size = 200) {
  return page.evaluate(async (size) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const c = document.createElement("canvas");
    c.width = size; c.height = size;
    const g = c.getContext("2d");
    const h = size / 2;
    g.fillStyle = "#ff0000"; g.fillRect(0, 0, h, h);
    g.fillStyle = "#00ff00"; g.fillRect(h, 0, h, h);
    g.fillStyle = "#0000ff"; g.fillRect(0, h, h, h);
    g.fillStyle = "#ffff00"; g.fillRect(h, h, h, h);
    const blob = await new Promise((res) => c.toBlob(res, "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "quad.png", { type: "image/png" }));
    const input = document.getElementById("fileInput");
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 100; i++) {
      const s = window.__pc_lastSrcCanvas;
      if (s && s.width === size && s.height === size) return true;
      await sleep(50);
    }
    return false;
  }, size);
}

/* 在屏幕右上象限拖选区并应用裁剪，返回裁后画布尺寸与中心像素 */
async function dragCropTopRight(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById("canvas");
    const r = canvas.getBoundingClientRect();
    const ev = (type, fx, fy) => new PointerEvent("pointer" + type, {
      bubbles: true, pointerId: 1, isPrimary: true, pointerType: "mouse",
      clientX: r.left + r.width * fx, clientY: r.top + r.height * fy,
    });
    canvas.dispatchEvent(ev("down", 0.62, 0.38));
    canvas.dispatchEvent(ev("move", 0.82, 0.18));
    canvas.dispatchEvent(ev("up", 0.82, 0.18));
    document.getElementById("cropApply").click();
    const d = canvas.getContext("2d")
      .getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
    return { w: canvas.width, h: canvas.height, rgb: [d[0], d[1], d[2]] };
  });
}

function classify([r, g, b]) {
  if (r > 200 && g < 80 && b < 80) return "red";
  if (g > 200 && r < 80 && b < 80) return "green";
  if (b > 200 && r < 80 && g < 80) return "blue";
  return "other";
}

/* 等会话快照真正落库（防抖 800ms + toBlob + IndexedDB 写入完成）。
   CI 慢机上固定 sleep 偶发不够，reload 后 restoreBar 不出现 */
async function waitSaved(page) {
  await expect.poll(async () => page.evaluate(() => new Promise((res) => {
    const rq = indexedDB.open("photochange", 1);
    rq.onupgradeneeded = () => { rq.result.createObjectStore("session"); };
    rq.onsuccess = () => {
      const db = rq.result;
      try {
        const get = db.transaction("session", "readonly").objectStore("session").get("last");
        get.onsuccess = () => res(get.result ? get.result.ts : 0);
        get.onerror = () => res(0);
      } catch (_) { res(0); }
    };
    rq.onerror = () => res(0);
  })), { timeout: 8000 }).toBeGreaterThan(0);
}

/* ---------- 启动自检 ---------- */
test.describe("启动", () => {
  test("页面加载，关键模块就位", async ({ page }) => {
    await freshPage(page);
    const boot = await page.evaluate(() => ({
      title: document.title,
      encoders: typeof window.__pcEncoders === "object",
      jspdf: typeof window.__pcLoadJsPdf === "function",
      goToPage: typeof window.goToPage === "function",
      metaDesc: !!document.querySelector('meta[name="description"]'),
      exposeGone: !document.querySelector('script[src*="expose"]'),
      hasImage: window.__pcHasImage === true,
      heroArt: (getComputedStyle(document.querySelector(".hero-title")).backgroundImage || "").includes("data:image/png"),
    }));
    expect(boot.title).toBe("PhotoChange — 免费在线图片工具");
    expect(boot.encoders).toBe(true);
    expect(boot.jspdf).toBe(true);
    expect(boot.goToPage).toBe(true);
    expect(boot.metaDesc).toBe(true);
    expect(boot.exposeGone).toBe(true);
    expect(boot.hasImage).toBe(false);
    expect(boot.heroArt).toBe(true);
  });
});

/* ---------- 上传 ---------- */
test.describe("上传", () => {
  test("注入图片进入编辑态", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const state = await page.evaluate(() => ({
      lastSrc: window.__pc_lastSrcCanvas.width + "x" + window.__pc_lastSrcCanvas.height,
      bodyClass: document.body.classList.contains("has-image"),
      canvas: document.getElementById("canvas").width + "x" + document.getElementById("canvas").height,
      fileName: document.getElementById("fileName").value,
    }));
    expect(state.lastSrc).toBe("200x200");
    expect(state.bodyClass).toBe(true);
    expect(state.canvas).toBe("200x200");
    expect(state.fileName).toBe("quad");
  });
});

/* ---------- 裁剪坐标矩阵：屏幕右上象限拖选，位图映射必须跟手 ----------
   颜色即断言：无变换=绿(位图右上)，旋转90°=红(位图左上)，
   镜像=红，旋转+镜像=蓝(位图左下)。旧 bug 在最后一种组合裁出绿色。 */
test.describe("裁剪坐标矩阵", () => {
  for (const t of [
    { name: "无变换 → 绿", rot: 0, fx: 1, fy: 1, expected: "green" },
    { name: "旋转90° → 红", rot: 90, fx: 1, fy: 1, expected: "red" },
    { name: "水平镜像 → 红", rot: 0, fx: -1, fy: 1, expected: "red" },
    { name: "旋转90°+镜像 → 蓝", rot: 90, fx: -1, fy: 1, expected: "blue" },
  ]) {
    test(t.name, async ({ page }) => {
      await freshPage(page);
      expect(await uploadQuad(page)).toBe(true);
      await page.evaluate(({ rot, fx, fy }) => {
        window.resetViewTransform();
        if (rot) window.rotateImage(rot);
        if (fx === -1) window.toggleFlip("x");
        if (fy === -1) window.toggleFlip("y");
      }, { rot: t.rot, fx: t.fx, fy: t.fy });
      const res = await dragCropTopRight(page);
      expect(classify(res.rgb)).toBe(t.expected);
    });
  }
});

/* ---------- 导出策略（开发者支持模式：免费无限制） ---------- */
test.describe("导出策略", () => {
  test("免费无限制：连导 2 次均成功", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    for (let i = 0; i < 2; i++) {
      const dl = page.waitForEvent("download", { timeout: 15000 });
      await page.evaluate(() => document.getElementById("downloadBtn").click());
      expect((await dl).suggestedFilename()).toMatch(/\.png$/);
    }
    expect(await page.evaluate(() => document.getElementById("proModal"))).toBeNull();
  });

  test("导出失败弹错误提示", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => {
      const fs = document.getElementById("formatSelect");
      fs.value = "pdf";
      fs.dispatchEvent(new Event("change", { bubbles: true }));
      /* 模拟编码失败：jspdf 存在但缺 jsPDF 构造器（懒加载下 delete 掉会被重新注入） */
      window.jspdf = {};
      document.getElementById("downloadBtn").click();
    });
    await expect(page.locator("#alert-message")).toContainText("导出失败");
  });

  test("无图导出被拦截", async ({ page }) => {
    await freshPage(page);
    await page.evaluate(() => document.getElementById("downloadBtn").click());
    await expect(page.locator("#alert-message")).toContainText("请先上传");
  });
});

/* ---------- 导出 ---------- */
test.describe("导出", () => {
  test("按目标体积导出触发 .jpg 下载且不超过目标", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => {
      const fs = document.getElementById("formatSelect");
      fs.value = "jpg";
      fs.dispatchEvent(new Event("change", { bubbles: true }));
      document.getElementById("targetKB").value = "50";
    });
    const dlPromise = page.waitForEvent("download", { timeout: 15000 });
    await page.evaluate(() => document.getElementById("downloadBtn").click());
    const dl = await dlPromise;
    expect(dl.suggestedFilename()).toMatch(/\.jpg$/);
    const size = fs.statSync(await dl.path()).size;
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThanOrEqual(55 * 1024);
  });

  /* 噪点图几乎压不动，1 KB 必然达不到 */
  const uploadNoise = (page, names) => page.evaluate(async (names) => {
    const c = document.createElement("canvas"); c.width = c.height = 300;
    const g = c.getContext("2d"), im = g.createImageData(300, 300);
    for (let i = 0; i < im.data.length; i++) im.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
    g.putImageData(im, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    const dt = new DataTransfer();
    names.forEach((n) => dt.items.add(new File([blob], n, { type: "image/png" })));
    const el = document.getElementById("fileInput");
    el.files = dt.files;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, names);

  test("压不到目标体积：照常下载并提示，与格式回退提示同时可见", async ({ page }) => {
    await freshPage(page);
    await uploadNoise(page, ["n.png"]);
    await page.waitForFunction(() => window.__pcHasImage === true);
    const dl = page.waitForEvent("download", { timeout: 15000 });
    await page.evaluate(() => {
      document.getElementById("targetKB").value = "1";
      document.getElementById("downloadBtn").click();
    });
    expect((await dl).suggestedFilename()).toBe("n.jpg");
    await expect(page.locator("#alert-message")).toContainText("压不到 1 KB");
    await expect(page.locator("#alert-message")).toContainText("已自动改用 JPG");
  });

  test("批量压不到目标体积：逐张标记，不弹窗", async ({ page }) => {
    await freshPage(page);
    await uploadNoise(page, ["a.png", "b.png"]);
    await page.evaluate(() => {
      document.getElementById("targetKB").value = "1";
      document.getElementById("downloadBtn").click();
    });
    const st = page.locator(".batch-status");
    await expect(st.nth(1)).toContainText("超出目标大小", { timeout: 15000 });
    await expect(st.nth(0)).toContainText("超出目标大小");
    await expect(page.locator("#custom-alert")).toBeHidden();
  });

  test("BMP/ICO 编码器输出合法文件头", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const bmp = await page.evaluate(async () => {
      const b = await window.__pcEncoders.bmp(window.__pc_lastSrcCanvas);
      const head = new Uint8Array(await b.slice(0, 2).arrayBuffer());
      return { size: b.size, magic: String.fromCharCode(head[0], head[1]) };
    });
    expect(bmp.magic).toBe("BM");
    expect(bmp.size).toBeGreaterThan(54);
    const ico = await page.evaluate(async () => {
      const b = await window.__pcEncoders.ico(window.__pc_lastSrcCanvas);
      const head = new Uint8Array(await b.slice(0, 6).arrayBuffer());
      const v = new DataView(head.buffer);
      return { size: b.size, type: v.getUint16(2, true), count: v.getUint16(4, true) };
    });
    expect(ico.type).toBe(1);
    expect(ico.count).toBeGreaterThanOrEqual(1);
    expect(ico.size).toBeGreaterThan(0);
  });
});

/* ---------- 编辑链路 ---------- */
test.describe("编辑", () => {
  test("裁剪后撤销恢复原尺寸", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const before = await page.evaluate(() => document.getElementById("canvas").width);
    expect(before).toBe(200);
    const res = await dragCropTopRight(page);
    expect(res.w).toBeLessThan(before);
    await page.evaluate(() => document.getElementById("toolUndo").click());
    const after = await page.evaluate(() => document.getElementById("canvas").width);
    expect(after).toBe(before);
  });

  test("目标体积输入框按格式启停", async ({ page }) => {
    await freshPage(page);
    const states = await page.evaluate(() => {
      const fs = document.getElementById("formatSelect");
      const kb = document.getElementById("targetKB");
      const out = {};
      for (const f of ["jpg", "png", "webp", "bmp", "ico", "pdf"]) {
        fs.value = f;
        fs.dispatchEvent(new Event("change", { bubbles: true }));
        out[f] = !kb.disabled;
      }
      return out;
    });
    expect(states).toEqual({ jpg: true, png: true, webp: true, bmp: false, ico: false, pdf: false });
  });
});

/* ---------- 双屏切换 ---------- */
test.describe("双屏切换", () => {
  test("位移等于首屏实际渲染高度", async ({ page }) => {
    await freshPage(page);
    const { heroH, ty } = await page.evaluate(() => {
      const track = document.getElementById("pageTrack");
      const heroH = track.children[0].getBoundingClientRect().height;
      window.goToPage(1);
      const m = /translateY\(-([\d.]+)px\)/.exec(track.style.transform || "");
      return { heroH, ty: m ? parseFloat(m[1]) : 0 };
    });
    expect(heroH).toBeGreaterThan(0);
    expect(Math.abs(ty - heroH)).toBeLessThan(1);
  });
});

/* ---------- 证件照：换底色 + 排版 ---------- */
test.describe("证件照", () => {
  test("换底色：蓝底变白底，前景保留", async ({ page }) => {
    await freshPage(page);
    /* 蓝底 + 中央红块 */
    const ok = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const c = document.createElement("canvas");
      c.width = 200; c.height = 200;
      const g = c.getContext("2d");
      g.fillStyle = "#1e88e5"; g.fillRect(0, 0, 200, 200);
      g.fillStyle = "#ff0000"; g.fillRect(60, 60, 80, 80);
      const blob = await new Promise((res) => c.toBlob(res, "image/png"));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], "id.png", { type: "image/png" }));
      const input = document.getElementById("fileInput");
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      for (let i = 0; i < 100; i++) {
        const s = window.__pc_lastSrcCanvas;
        if (s && s.width === 200) return true;
        await sleep(50);
      }
      return false;
    });
    expect(ok).toBe(true);
    await page.evaluate(() => {
      document.getElementById("toolId").click();       /* 打开面板并自动探测原背景 */
    });
    await page.evaluate(() => {
      document.getElementById("idNew").value = "#ffffff";
      document.getElementById("applyBg").click();
    });
    const px = await page.evaluate(() => {
      const canvas = document.getElementById("canvas");
      const g = canvas.getContext("2d");
      const at = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data);
      return {
        corner: at(3, 3),
        center: at(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2)),
      };
    });
    expect(px.corner[0]).toBeGreaterThan(230);       /* 白底 */
    expect(px.corner[1]).toBeGreaterThan(230);
    expect(px.corner[2]).toBeGreaterThan(230);
    expect(px.center[0]).toBeGreaterThan(180);       /* 红色前景保留 */
    expect(px.center[1]).toBeLessThan(80);
  });

  test("生成六寸排版：触发下载", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const dlPromise = page.waitForEvent("download", { timeout: 15000 });
    await page.evaluate(() => document.getElementById("genLayout").click());
    const dl = await dlPromise;
    expect(dl.suggestedFilename()).toMatch(/-排版\.jpg$/);
  });
});

/* ---------- 装饰 ---------- */
test.describe("装饰", () => {
  test("边框：画布扩边且边框色正确", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => {
      document.getElementById("decoBorder").value = "10";
      document.getElementById("decoColor").value = "#ff0000";
      document.getElementById("applyDeco").click();
    });
    const px = await page.evaluate(() => {
      const canvas = document.getElementById("canvas");
      const g = canvas.getContext("2d");
      const d = g.getImageData(2, 2, 1, 1).data;
      return { size: canvas.width + "x" + canvas.height, corner: [d[0], d[1], d[2]] };
    });
    expect(px.size).toBe("220x220");
    expect(px.corner[0]).toBeGreaterThan(180);
    expect(px.corner[1]).toBeLessThan(80);
  });

  test("圆角：四角透明、中心不透明", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => {
      document.getElementById("decoRadius").value = "30";
      document.getElementById("applyDeco").click();
    });
    const px = await page.evaluate(() => {
      const canvas = document.getElementById("canvas");
      const g = canvas.getContext("2d");
      const corner = g.getImageData(2, 2, 1, 1).data[3];
      const center = g.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data[3];
      return { corner, center };
    });
    expect(px.corner).toBe(0);
    expect(px.center).toBe(255);
  });
});

/* ---------- 平铺水印 ---------- */
test.describe("水印扩展", () => {
  test("平铺模式亮像素远多于单个模式", async ({ page }) => {
    await freshPage(page);
    /* 深色底图 */
    const ok = await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const c = document.createElement("canvas");
      c.width = 200; c.height = 200;
      const g = c.getContext("2d");
      g.fillStyle = "#101418"; g.fillRect(0, 0, 200, 200);
      const blob = await new Promise((res) => c.toBlob(res, "image/png"));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], "dark.png", { type: "image/png" }));
      const input = document.getElementById("fileInput");
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      for (let i = 0; i < 100; i++) {
        const s = window.__pc_lastSrcCanvas;
        if (s && s.width === 200) return true;
        await sleep(50);
      }
      return false;
    });
    expect(ok).toBe(true);
    await page.evaluate(() => {
      document.getElementById("wmEnable").checked = true;
      document.getElementById("wmEnable").dispatchEvent(new Event("change", { bubbles: true }));
      document.getElementById("wmText").value = "水印测试";
      document.getElementById("wmText").dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("wmOpacity").value = "1";
      document.getElementById("wmOpacity").dispatchEvent(new Event("input", { bubbles: true }));
    });
    const countBright = () => page.evaluate(() => {
      const canvas = document.getElementById("canvas");
      const d = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 16) {
        if (d[i - 3] > 200 && d[i - 2] > 200 && d[i - 1] > 200) n++;
      }
      return n;
    });
    await page.evaluate(() => {
      document.getElementById("wmMode").value = "single";
      document.getElementById("wmMode").dispatchEvent(new Event("change", { bubbles: true }));
    });
    const single = await countBright();
    await page.evaluate(() => {
      document.getElementById("wmMode").value = "tile";
      document.getElementById("wmMode").dispatchEvent(new Event("change", { bubbles: true }));
    });
    const tile = await countBright();
    expect(tile).toBeGreaterThan(single * 3);
    expect(tile).toBeGreaterThan(10);
  });
});

/* ---------- 批量处理 ---------- */
test.describe("批量处理", () => {
  test("多选上传 3 张，导出扣 3 次额度并逐张下载", async ({ page }) => {
    await freshPage(page);
    await page.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 120; c.height = 120;
      const g = c.getContext("2d");
      g.fillStyle = "#3a7bd5"; g.fillRect(0, 0, 120, 120);
      const blob = await new Promise((res) => c.toBlob(res, "image/png"));
      const dt = new DataTransfer();
      for (const n of ["a.png", "b.png", "c.png"]) {
        dt.items.add(new File([blob], n, { type: "image/png" }));
      }
      const input = document.getElementById("fileInput");
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect(page.locator("#batchPanel")).toBeVisible();
    await expect(page.locator("#batchCount")).toContainText("3");
    const downloads = [];
    page.on("download", (d) => downloads.push(d));
    await page.evaluate(() => document.getElementById("downloadBtn").click());
    await expect.poll(() => downloads.length, { timeout: 15000 }).toBe(3);
    const statuses = await page.locator(".batch-status").allTextContents();
    expect(statuses.filter((s) => s.indexOf("✓") === 0).length).toBe(3);
  });
});

/* ---------- HEIC ---------- */
/* fixtures 是真实的 HEVC 编码文件：页面 CSP 曾拦掉解码 worker，用假文件测不出来 */
test.describe("HEIC", () => {
  const fixture = (n) => path.join(__dirname, "fixtures", n);
  const png = {
    name: "c.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  };
  /* PNG 文件头里的宽高 */
  const pngSize = async (d) => {
    const b = fs.readFileSync(await d.path());
    return b.readUInt32BE(16) + "x" + b.readUInt32BE(20);
  };

  test("单张 HEIC 解码进画布，方位与颜色正确", async ({ page }) => {
    await freshPage(page);
    await page.setInputFiles("#fileInput", fixture("quad-200x120.heic"));
    await expect.poll(() => page.evaluate(() => {
      const s = window.__pc_lastSrcCanvas;
      return s ? s.width + "x" + s.height : "";
    }), { timeout: 15000 }).toBe("200x120");
    const px = await page.evaluate(() => {
      const g = window.__pc_lastSrcCanvas.getContext("2d");
      return [[50, 30], [150, 30], [50, 90]].map(([x, y]) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3));
    });
    expect(px.map(classify)).toEqual(["red", "green", "blue"]);
    expect(await page.locator("#fileName").inputValue()).toBe("quad-200x120");
  });

  test("批量混选 HEIC 与 PNG 全部导出，首张可预览", async ({ page }) => {
    await freshPage(page);
    const files = [fixture("quad-200x120.heic"), fixture("solid-120x200.heic")]
      .map((f) => ({ name: path.basename(f), mimeType: "", buffer: fs.readFileSync(f) }));
    await page.setInputFiles("#fileInput", [...files, png]);
    await expect.poll(() => page.evaluate(() => (window.__pc_lastSrcCanvas || {}).width), { timeout: 15000 }).toBe(200);
    const downloads = [];
    page.on("download", (d) => downloads.push(d));
    await page.evaluate(() => document.getElementById("downloadBtn").click());
    await expect.poll(() => downloads.length, { timeout: 15000 }).toBe(3);
    expect(downloads.map((d) => d.suggestedFilename())).toEqual(["quad-200x120.png", "solid-120x200.png", "c.png"]);
    expect(await pngSize(downloads[0])).toBe("200x120");
    expect(await pngSize(downloads[1])).toBe("120x200");
  });

  test("批量中损坏的 HEIC 只标记自身失败，不影响其余", async ({ page }) => {
    await freshPage(page);
    await page.setInputFiles("#fileInput", [
      png,
      { name: "bad.heic", mimeType: "image/heic", buffer: Buffer.from("not a heic file") },
      { name: "ok.heic", mimeType: "image/heic", buffer: fs.readFileSync(fixture("solid-120x200.heic")) },
    ]);
    await page.evaluate(() => document.getElementById("downloadBtn").click());
    const st = page.locator(".batch-status");
    await expect(st.nth(2)).toContainText("✓", { timeout: 15000 });
    await expect(st.nth(0)).toContainText("✓");
    await expect(st.nth(1)).toContainText("✗ HEIC 解码失败");
  });
});

/* ---------- 会话恢复 ---------- */
test.describe("会话恢复", () => {
  test("刷新后可恢复上次的裁剪结果", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    expect(await uploadQuad(page)).toBe(true);
    const cropped = await dragCropTopRight(page);
    expect(cropped.w).toBeLessThan(200);
    await waitSaved(page);
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#restoreBar")).toBeVisible();
    await page.evaluate(() => document.getElementById("restoreYes").click());
    await expect.poll(
      () => page.evaluate(() => window.__pcHasImage === true),
      { timeout: 5000 },
    ).toBe(true);
    const size = await page.evaluate(() => document.getElementById("canvas").width);
    expect(size).toBe(cropped.w);
  });
});

/* ---------- 参数改动自动保存 ---------- */
test.describe("参数改动自动保存", () => {
  const readSession = (page) => page.evaluate(() => new Promise((res) => {
    const rq = indexedDB.open("photochange", 1);
    rq.onsuccess = () => {
      const get = rq.result.transaction("session", "readonly").objectStore("session").get("last");
      get.onsuccess = () => { rq.result.close(); res(get.result && { meta: get.result.meta, view: get.result.view }); };
    };
  }));
  const input = (id, value) => [([id, value]) => {
    const el = document.getElementById(id);
    if (el.type === "checkbox") el.checked = value; else el.value = value;
    el.dispatchEvent(new Event(el.type === "checkbox" ? "change" : "input", { bubbles: true }));
  }, [id, value]];

  /* 上传触发的首次快照落库之后再改：只有改动本身能触发新的保存 */
  for (const [name, act, read, want] of [
    ["调色", input("adjBrightness", "1.3"), (s) => s.meta.adjB, "1.3"],
    ["水印", input("wmEnable", true), (s) => s.meta.wmEnable, true],
    ["文件名", input("fileName", "renamed"), (s) => s.meta.fileName, "renamed"],
    ["旋转", [() => document.querySelector('[data-act="rotate-cw"]').click()], (s) => s.view.r, 90],
    ["镜像", [() => document.querySelector('[data-act="flip-x"]').click()], (s) => s.view.fx, -1],
  ]) {
    test("只改" + name + "也会存快照", async ({ page }) => {
      await freshPage(page);
      expect(await uploadQuad(page)).toBe(true);
      await waitSaved(page);
      expect(read(await readSession(page))).not.toBe(want);
      await page.evaluate(...act);
      await expect.poll(async () => read(await readSession(page)), { timeout: 5000 }).toBe(want);
    });
  }
});

/* ---------- 尺寸适配模式 ---------- */
test.describe("尺寸适配", () => {
  test("stretch/contain/cover 输出正确", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const apply = (mode) => page.evaluate((mode) => {
      document.getElementById("fitMode").value = mode;
      document.getElementById("widthInput").value = "100";
      document.getElementById("heightInput").value = "400";
      document.getElementById("applyResize").click();
    }, mode);
    const undo = () => page.evaluate(() => document.getElementById("toolUndo").click());
    /* 采样工作位图而非预览画布：预览按容器缩放（100×400 长图在 720p 视口会被
       缩到 <200px 高），位图坐标直接读预览会越界读到透明像素 */
    const px = (x, y) => page.evaluate(([x, y]) => {
      const c = window.__pc_lastSrcCanvas;
      const d = c.getContext("2d").getImageData(x, y, 1, 1).data;
      return [d[0], d[1], d[2], d[3]];
    }, [x, y]);
    /* stretch 200×200 → 100×400：采样 (25,100) 对应源 (50,50) = 红色象限 */
    await apply("stretch");
    let p = await px(25, 100);
    expect(p[0]).toBeGreaterThan(200);
    await undo();
    /* contain：留白透明，绘制区不透明 */
    await apply("contain");
    p = await px(2, 2);
    expect(p[3]).toBe(0);
    p = await px(50, 200);
    expect(p[3]).toBe(255);
    await undo();
    /* cover：无透明填满 */
    await apply("cover");
    p = await px(2, 2);
    expect(p[3]).toBe(255);
    /* 预览画布按容器缩放，工作位图才是真实输出尺寸 */
    const dims = await page.evaluate(() =>
      window.__pc_lastSrcCanvas.width + "x" + window.__pc_lastSrcCanvas.height);
    expect(dims).toBe("100x400");
  });
});

/* ---------- 水印定位 ---------- */
test.describe("水印定位", () => {
  test("九宫格：tl 与 br 亮像素集中在对应象限", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const setPos = (pos) => page.evaluate((pos) => {
      const on = document.getElementById("wmEnable");
      on.checked = true; on.dispatchEvent(new Event("change", { bubbles: true }));
      const t = document.getElementById("wmText");
      t.value = "WWW"; t.dispatchEvent(new Event("input", { bubbles: true }));
      const o = document.getElementById("wmOpacity");
      o.value = "1"; o.dispatchEvent(new Event("input", { bubbles: true }));
      const p = document.getElementById("wmPos");
      p.value = pos; p.dispatchEvent(new Event("change", { bubbles: true }));
    }, pos);
    const quads = () => page.evaluate(() => {
      const c = document.getElementById("canvas");
      const w = c.width, h = c.height;
      const d = c.getContext("2d").getImageData(0, 0, w, h).data;
      let tl = 0, br = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (d[i] > 220 && d[i + 1] > 220 && d[i + 2] > 220) {
            if (y < h / 2 && x < w / 2) tl++;
            if (y >= h / 2 && x >= w / 2) br++;
          }
        }
      }
      return { tl, br };
    });
    await setPos("tl");
    const a = await quads();
    await setPos("br");
    const b = await quads();
    expect(a.tl).toBeGreaterThan(a.br * 3);
    expect(b.br).toBeGreaterThan(b.tl * 3);
  });
});

/* ---------- 裁剪越界 ---------- */
test.describe("裁剪越界", () => {
  /* 从 (50%,50%) 拖到画布外，应用后返回裁剪结果的尺寸与透明像素数 */
  const dragOut = (page, aspect, fx, fy) => page.evaluate(([aspect, fx, fy]) => {
    document.getElementById("stripAspect").value = aspect;
    const canvas = document.getElementById("canvas");
    const r = canvas.getBoundingClientRect();
    const fire = (type, x, y) => canvas.dispatchEvent(new PointerEvent("pointer" + type, {
      bubbles: true, pointerId: 1, isPrimary: true, pointerType: "mouse",
      clientX: r.left + r.width * x, clientY: r.top + r.height * y,
    }));
    fire("down", 0.5, 0.5); fire("move", fx, fy); fire("up", fx, fy);
    document.getElementById("cropApply").click();
    const s = window.__pc_lastSrcCanvas;
    const d = s.getContext("2d").getImageData(0, 0, s.width, s.height).data;
    let clear = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 255) clear++;
    return { w: s.width, h: s.height, clear };
  }, [aspect, fx, fy]);

  for (const [name, aspect, fx, fy, w, h] of [
    ["自由比例拖出右下角", "free", 1.4, 1.3, 100, 100],
    ["自由比例拖出左上角", "free", -0.4, -0.3, 100, 100],
    ["16:9 补齐的边越界时保持比例", "16:9", 0.6, 1.5, 100, 56],
  ]) {
    test(name + "，不留透明边", async ({ page }) => {
      await freshPage(page);
      expect(await uploadQuad(page)).toBe(true);
      const res = await dragOut(page, aspect, fx, fy);
      expect(res.clear).toBe(0);
      expect(Math.abs(res.w - w)).toBeLessThanOrEqual(1);
      expect(Math.abs(res.h - h)).toBeLessThanOrEqual(1);
    });
  }

  test("键盘扩选到画布外，不留透明边", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const res = await page.evaluate(() => {
      const canvas = document.getElementById("canvas");
      const kd = (key, shiftKey) => canvas.dispatchEvent(
        new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
      kd("ArrowRight", false);
      for (let i = 0; i < 60; i++) kd("ArrowRight", true);
      kd("Enter", false);
      const s = window.__pc_lastSrcCanvas;
      return { w: s.width, right: s.getContext("2d").getImageData(s.width - 1, 0, 1, 1).data[3] };
    });
    expect(res).toEqual({ w: 120, right: 255 });
  });
});

/* ---------- 键盘裁剪 ---------- */
test.describe("键盘裁剪", () => {
  test("方向键建选区，Shift 扩选，Enter 应用", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => {
      const canvas = document.getElementById("canvas");
      canvas.focus();
      const kd = (key, shift) => canvas.dispatchEvent(
        new KeyboardEvent("keydown", { key, shiftKey: !!shift, bubbles: true, cancelable: true }));
      kd("ArrowRight");                                   /* 中心建 20% 选区 */
      for (let i = 0; i < 5; i++) kd("ArrowRight", true); /* Shift 加宽 */
      for (let i = 0; i < 5; i++) kd("ArrowDown", true);  /* Shift 加高 */
      kd("Enter");                                        /* 应用裁剪 */
    });
    const dims = await page.evaluate(() =>
      document.getElementById("canvas").width + "x" + document.getElementById("canvas").height);
    const [w, h] = dims.split("x").map(Number);
    expect(w).toBeLessThan(200);
    expect(h).toBeLessThan(200);
    expect(w).toBeGreaterThan(20);
  });

  test("画布聚焦时方向键不触发翻页", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const before = await page.evaluate(() => document.getElementById("pageTrack").style.transform);
    await page.evaluate(() => {
      const canvas = document.getElementById("canvas");
      canvas.focus();
      canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    const after = await page.evaluate(() => document.getElementById("pageTrack").style.transform);
    expect(after).toBe(before);
  });
});

/* ---------- 会话恢复：参数与视图 ---------- */
test.describe("会话恢复扩展", () => {
  test("恢复水印/调整参数与旋转镜像", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => {
      const on = document.getElementById("wmEnable");
      on.checked = true; on.dispatchEvent(new Event("change", { bubbles: true }));
      const t = document.getElementById("wmText");
      t.value = "ABC"; t.dispatchEvent(new Event("input", { bubbles: true }));
      const b = document.getElementById("adjBrightness");
      b.value = "1.2"; b.dispatchEvent(new Event("input", { bubbles: true }));
      window.rotateImage(90);
      window.toggleFlip("x");
    });
    await waitSaved(page);
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("#restoreBar")).toBeVisible();
    await page.evaluate(() => document.getElementById("restoreYes").click());
    await expect.poll(() => page.evaluate(() => window.__pcHasImage === true), { timeout: 5000 }).toBe(true);
    const st = await page.evaluate(() => ({
      wm: document.getElementById("wmEnable").checked,
      text: document.getElementById("wmText").value,
      b: document.getElementById("adjBrightness").value,
      rot: window.currentRotation,
      fx: window.__pcFlip.x,
    }));
    expect(st.wm).toBe(true);
    expect(st.text).toBe("ABC");
    expect(st.b).toBe("1.2");
    expect(st.rot).toBe(90);
    expect(st.fx).toBe(-1);
  });
});

/* ---------- 渲染回归 ---------- */
test.describe("渲染回归", () => {
  test("固定操作序列的导出管线输出确定性像素", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const res = await page.evaluate(async () => {
      /* 图片水印（运行时合成圆点，不依赖系统字体，跨平台稳定） */
      const wc = document.createElement("canvas"); wc.width = 40; wc.height = 40;
      const wg = wc.getContext("2d");
      wg.fillStyle = "#ffffff";
      wg.beginPath(); wg.arc(20, 20, 14, 0, Math.PI * 2); wg.fill();
      const blob = await new Promise((r) => wc.toBlob(r, "image/png"));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], "wm.png", { type: "image/png" }));
      const inp = document.getElementById("wmImgInput");
      inp.files = dt.files;
      inp.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 400));
      const type = document.getElementById("wmType");
      type.value = "image"; type.dispatchEvent(new Event("change", { bubbles: true }));
      const o = document.getElementById("wmOpacity");
      o.value = "1"; o.dispatchEvent(new Event("input", { bubbles: true }));
      const on = document.getElementById("wmEnable");
      on.checked = true; on.dispatchEvent(new Event("change", { bubbles: true }));
      const mode = document.getElementById("wmMode");
      mode.value = "single"; mode.dispatchEvent(new Event("change", { bubbles: true }));
      const pos = document.getElementById("wmPos");
      pos.value = "mm"; pos.dispatchEvent(new Event("change", { bubbles: true }));
      window.rotateImage(90);
      window.toggleFlip("x");
      const b = document.getElementById("adjBrightness");
      b.value = "0.8"; b.dispatchEvent(new Event("input", { bubbles: true }));
      const out = window.__pcBuildExportCanvas(window.__pc_lastSrcCanvas);
      /* 旋转90°+镜像后：左上角 = 源图红色象限 × 亮度0.8 = (204,0,0) */
      const corner = out.getContext("2d").getImageData(10, 10, 1, 1).data;
      const all = out.getContext("2d").getImageData(0, 0, out.width, out.height).data;
      let bright = 0;
      for (let i = 0; i < all.length; i += 4) {
        if (all[i] > 220 && all[i + 1] > 220 && all[i + 2] > 220) bright++;
      }
      return { r: corner[0], g: corner[1], b: corner[2], bright };
    });
    expect(res.r).toBeGreaterThan(180);
    expect(res.g).toBeLessThan(30);
    expect(res.b).toBeLessThan(30);
    expect(res.bright).toBeGreaterThan(50);
  });
});

/* ---------- 资源预算 ---------- */
test.describe("资源预算", () => {
  test("首屏同步 JS/CSS 体积受控，重型库不进首屏", async () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const root = path.join(__dirname, "..");
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    /* 懒加载库不允许出现在首屏 HTML */
    expect(html).not.toContain("vendor/jspdf");
    expect(html).not.toContain("vendor/heic2any");
    const local = (re) => [...html.matchAll(re)].map((m) => m[1]);
    const scripts = local(/src="\.\/([^"?]+)(?:\?v=[0-9a-f]+)?"/g).filter((f) => f.endsWith(".js"));
    const styles = local(/href="\.\/([^"?]+)(?:\?v=[0-9a-f]+)?"/g).filter((f) => f.endsWith(".css"));
    const size = (f) => fs.statSync(path.join(root, f)).size;
    expect(scripts.length).toBeGreaterThan(3);
    let total = 0;
    for (const f of scripts) {
      expect(size(f)).toBeLessThan(100 * 1024);
      total += size(f);
    }
    expect(total).toBeLessThan(200 * 1024);
    for (const f of styles) expect(size(f)).toBeLessThan(40 * 1024);
  });
});

/* ---------- 证件照色板 ---------- */
test.describe("证件照色板", () => {
  test("点击预设色板写入目标底色", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => {
      document.getElementById("toolId").click();
      document.querySelector('#stripId .swatch[data-c="#be0011"]').click();
    });
    const v = await page.evaluate(() => document.getElementById("idNew").value);
    expect(v.toLowerCase()).toBe("#be0011");
  });
});

/* ---------- 批量截断 ---------- */
test.describe("批量截断", () => {
  test("超 30 张明确提示且只取 30", async ({ page }) => {
    await freshPage(page);
    await page.evaluate(async () => {
      const c = document.createElement("canvas"); c.width = 60; c.height = 60;
      const g = c.getContext("2d"); g.fillStyle = "#888888"; g.fillRect(0, 0, 60, 60);
      const blob = await new Promise((r) => c.toBlob(r, "image/png"));
      const dt = new DataTransfer();
      for (let i = 0; i < 32; i++) dt.items.add(new File([blob], "f" + i + ".png", { type: "image/png" }));
      const input = document.getElementById("fileInput");
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect(page.locator("#alert-message")).toContainText("最多批量处理 30 张");
    await page.evaluate(() => document.querySelector("#custom-alert .alert-btn").click());
    await expect(page.locator("#batchCount")).toContainText("已选 30 张");
  });
});

/* ---------- 移动端视口 ---------- */
test.describe("移动端视口", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("上传→裁剪→导出全链路", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    const res = await dragCropTopRight(page);
    expect(res.w).toBeLessThan(200);
    const dl = page.waitForEvent("download", { timeout: 15000 });
    await page.evaluate(() => document.getElementById("downloadBtn").click());
    expect((await dl).suggestedFilename()).toMatch(/\.png$/);
  });

  test("双屏切换后画布在工作区可见", async ({ page }) => {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => window.goToPage(1));
    await page.waitForTimeout(1200);
    const vis = await page.evaluate(() => {
      const r = document.getElementById("canvas").getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1;
    });
    expect(vis).toBe(true);
  });
});

/* ---------- 双指捏合 ---------- */
test.describe("双指捏合", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  /* 经 CDP 注入真实触摸，由浏览器自己生成 PointerEvent（isPrimary、capture、touch-action 均与真机一致） */
  async function setup(page) {
    await freshPage(page);
    expect(await uploadQuad(page)).toBe(true);
    await page.evaluate(() => window.goToPage(1));
    await page.waitForTimeout(1200);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", {
      type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })),
    });
    const box = await page.locator(".canvas-wrap").boundingBox();
    return { touch, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
  }
  const zoom = (page) => page.evaluate(() => window.__pcZoom);

  test("张开放大、捏拢缩小，结束后单指仍可框选", async ({ page }) => {
    const { touch, cx, cy } = await setup(page);
    await touch("touchStart", [[cx - 30, cy]]);
    await touch("touchStart", [[cx - 30, cy], [cx + 30, cy]]);
    for (const d of [40, 50, 60]) await touch("touchMove", [[cx - d, cy], [cx + d, cy]]);
    /* 触摸移动按帧合并派发，轮询等最后一帧到达 */
    await expect.poll(() => zoom(page)).toBeCloseTo(2, 1);
    await expect(page.locator("#zoom-text")).toHaveText("200%");
    for (const d of [45, 30, 15]) await touch("touchMove", [[cx - d, cy], [cx + d, cy]]);
    await expect.poll(() => zoom(page)).toBeCloseTo(0.5, 1);
    await touch("touchEnd", []);

    await page.evaluate(() => window.resetViewTransform());
    await page.waitForTimeout(400);
    await touch("touchStart", [[cx - 40, cy - 40]]);
    await touch("touchMove", [[cx, cy]]);
    await touch("touchMove", [[cx + 40, cy + 40]]);
    await touch("touchEnd", []);
    expect(await zoom(page)).toBe(1);
    await page.evaluate(() => document.getElementById("cropApply").click());
    const w = await page.evaluate(() => window.__pc_lastSrcCanvas.width);
    expect(Math.abs(w - 80)).toBeLessThanOrEqual(2);
  });

  test("手指落在画布外的空白处也能缩放", async ({ page }) => {
    const { touch, cx, cy } = await setup(page);
    /* 画布 200px 宽，±130 均在画布外、容器内 */
    await touch("touchStart", [[cx - 130, cy]]);
    await touch("touchStart", [[cx - 130, cy], [cx + 130, cy]]);
    for (const d of [110, 90, 65]) await touch("touchMove", [[cx - d, cy], [cx + d, cy]]);
    await touch("touchEnd", []);
    await expect.poll(() => zoom(page)).toBeCloseTo(0.5, 1);
  });
});

/* ---------- JS 覆盖率 ---------- */
test.describe("覆盖率", () => {
  test("主流程执行覆盖项目 JS 达到基线", async ({ page }) => {
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");
    expect(await uploadQuad(page)).toBe(true);
    await dragCropTopRight(page);
    await page.evaluate(() => {
      document.getElementById("toolUndo").click();
      document.getElementById("widthInput").value = "120";
      document.getElementById("heightInput").value = "120";
      document.getElementById("applyResize").click();
      const on = document.getElementById("wmEnable");
      on.checked = true; on.dispatchEvent(new Event("change", { bubbles: true }));
      const t = document.getElementById("wmText");
      t.value = "CV"; t.dispatchEvent(new Event("input", { bubbles: true }));
      const b = document.getElementById("adjBrightness");
      b.value = "1.1"; b.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("toolId").click();
      document.getElementById("toolDeco").click();
    });
    const dl = page.waitForEvent("download", { timeout: 15000 });
    await page.evaluate(() => document.getElementById("downloadBtn").click());
    await dl;
    const entries = await page.coverage.stopJSCoverage();
    const origin = new URL(page.url()).origin;
    const rows = [];
    const neverCalled = [];
    let fns = 0, hit = 0;
    for (const e of entries) {
      let u;
      try { u = new URL(e.url); } catch (_) { continue; }
      if (u.origin !== origin || !u.pathname.endsWith(".js")) continue;
      let fileFns = 0, fileHit = 0;
      for (const f of e.functions) {
        /* 只统计具名函数：顶层脚本体与匿名函数必然/无法判定，排除 */
        if (!f.functionName) continue;
        fileFns++;
        const called = f.ranges && f.ranges[0] && f.ranges[0].count > 0;
        if (called) fileHit++;
        else neverCalled.push(u.pathname.split("/").pop() + ":" + f.functionName);
      }
      if (!fileFns) continue;
      fns += fileFns;
      hit += fileHit;
      rows.push({ file: u.pathname.split("/").pop(), pct: Math.round((100 * fileHit) / fileFns) });
    }
    rows.sort((a, b) => a.pct - b.pct);
    const overall = fns ? Math.round((100 * hit) / fns) : 0;
    console.log("[覆盖率] 具名函数调用率 总体 " + overall + "%（" + hit + "/" + fns + "）");
    for (const r of rows) console.log("[覆盖率]   " + r.file.padEnd(20) + r.pct + "%");
    if (neverCalled.length) console.log("[覆盖率]   未调用: " + neverCalled.join(", "));
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(overall).toBeGreaterThanOrEqual(45);
  });
});

/* ---------- 安装到主屏幕 ---------- */
test.describe("安装入口", () => {
  test("beforeinstallprompt 后出现按钮，点击触发原生安装", async ({ page }) => {
    await freshPage(page);
    expect(await page.evaluate(() =>
      document.getElementById("installBtn").classList.contains("hidden"))).toBe(true);
    await page.evaluate(() => {
      const e = new Event("beforeinstallprompt");
      e.prompt = function () { window.__pcPrompted = true; };
      e.userChoice = Promise.resolve({ outcome: "accepted" });
      window.dispatchEvent(e);
    });
    expect(await page.evaluate(() =>
      document.getElementById("installBtn").classList.contains("hidden"))).toBe(false);
    await page.evaluate(() => document.getElementById("installBtn").click());
    expect(await page.evaluate(() => window.__pcPrompted === true)).toBe(true);
  });
});

test.describe("安装入口(iOS Safari)", () => {
  test.use({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  test("无 prompt 事件时点击给出添加到主屏幕指引", async ({ page }) => {
    await freshPage(page);
    expect(await page.evaluate(() =>
      document.getElementById("installBtn").classList.contains("hidden"))).toBe(false);
    await page.evaluate(() => document.getElementById("installBtn").click());
    await expect(page.locator("#alert-message")).toContainText("添加到主屏幕");
  });
});

/* ---------- PWA ---------- */
test.describe("PWA", () => {
  test("manifest 与 service worker 资源可用", async ({ page }) => {
    await freshPage(page);
    const res = await page.evaluate(async () => {
      const m = await fetch("./manifest.webmanifest");
      const s = await fetch("./service-worker.js");
      return {
        manifestOk: m.ok,
        swOk: s.ok,
        manifestLink: !!document.querySelector('link[rel="manifest"]'),
        themeColor: !!document.querySelector('meta[name="theme-color"]'),
      };
    });
    expect(res.manifestOk).toBe(true);
    expect(res.swOk).toBe(true);
    expect(res.manifestLink).toBe(true);
    expect(res.themeColor).toBe(true);
  });
});

/* ---------- 隐私信任层 ---------- */
test.describe("隐私信任层", () => {
  test("拖放区隐私信任条就位", async ({ page }) => {
    await freshPage(page);
    await expect(page.locator(".privacy-strip")).toContainText("全程本地处理");
    await expect(page.locator(".privacy-strip")).toContainText("图片永不上传");
  });
});
