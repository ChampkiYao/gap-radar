// ==UserScript==
// @name         Gap Radar 快速导入
// @namespace    gap-radar.local
// @version      1.0.0
// @description  在 BOSS 页面一键把整页文字导入 Gap Radar，或复制整页文字（绕过防复制）
// @match        https://www.zhipin.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  var BASE = 'http://127.0.0.1:8788';

  function text(selector) {
    var el = document.querySelector(selector);
    return el && el.innerText ? el.innerText.replace(/\s+/g, ' ').trim() : '';
  }

  function firstText(selectors) {
    for (var i = 0; i < selectors.length; i += 1) {
      var value = text(selectors[i]);
      if (value) return value;
    }
    return '';
  }

  function button(label, onClick) {
    var el = document.createElement('button');
    el.textContent = label;
    el.style.cssText = [
      'padding:8px 12px',
      'border-radius:6px',
      'border:1px solid #409eff',
      'background:#ecf5ff',
      'color:#409eff',
      'cursor:pointer',
      'font-size:13px',
      'box-shadow:0 2px 8px rgba(0,0,0,.15)',
    ].join(';');
    el.addEventListener('click', onClick);
    return el;
  }

  var box = document.createElement('div');
  box.style.cssText =
    'position:fixed;right:16px;bottom:88px;z-index:99999;display:flex;flex-direction:column;gap:8px';

  box.appendChild(
    button('导入到 Gap Radar', function () {
      var title = text('h1') || document.title || '';
      var company = firstText([
        '.sider-company .company-name',
        '.company-info .company-name',
        '.company-info .name',
        '.job-company',
        '.company-name',
        'a[href*="/gongsi/"]',
      ]);
      var salary =
        firstText(['.salary', '.job-salary', '.info-primary .salary', '.job-primary .salary']) || '';
      var jd = text('.job-sec-text') || text('.job-detail-section') || text('.detail-content');
      if (!jd) jd = document.body.innerText.slice(0, 12000);

      var raw = ['【标题】' + title, '【公司】' + company, '【薪资】' + salary, '【JD】', jd].join('\n');
      window.open(BASE + '/import?text=' + encodeURIComponent(raw), '_blank');
    }),
  );

  box.appendChild(
    button('复制整页文字', async function () {
      try {
        await navigator.clipboard.writeText(document.body.innerText);
        alert('已复制整页文字，去 Gap Radar 粘贴');
      } catch (error) {
        prompt('复制失败，手动复制：', document.body.innerText);
      }
    }),
  );

  document.body.appendChild(box);
})();
