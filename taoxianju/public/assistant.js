/* Recommendations use only the current store menu. All monetary comparisons are in fen. */
(() => {
  'use strict';
  const normalize = s => String(s).toLowerCase().normalize('NFKC').replace(/[\s!?？！，。、]/g, '');
  function amount(text) {
    const digits = '零一二三四五六七八九';
    if (/^[0-9.]+$/.test(text)) return Number(text);
    const parts = text.replace(/两/g, '二').split('十');
    if (parts.length === 1) return digits.indexOf(parts[0]);
    return (digits.indexOf(parts[0]) || 1) * 10 + digits.indexOf(parts[1]);
  }

  function findBudget(query) {
    const q = query.replace(/([一二两三四五六七八九十零]+)(?=块|元|以[内下]|之内)/g, n => amount(n));
    const match = q.match(/(?:预算|不超过|低于|人均|少于|最多|不高于|[¥￥])([\d.]+)/) ||
      q.match(/([\d.]+)(?:元|块|以内|以下|之内)/);
    if (!match) return null;
    const price = Math.round(Number(match[1]) * 100);
    return Number.isSafeInteger(price) ? price - Number(/低于|少于/.test(q)) : null;
  }

  function mentions(dish, query) {
    const name = normalize(dish.name);
    if (query.includes(name)) return 100 + name.length;
    // Prefer a longer matching name fragment, e.g. 鱼籽炸酱 rather than 炸酱.
    let length = 0;
    for (let start = 0; start < name.length; start++) {
      for (let n = Math.max(2, length + 1); start + n <= name.length; n++) {
        if (query.includes(name.slice(start, start + n))) length = n;
      }
    }
    return length;
  }

  window.askMenu = (question, menu) => {
    const q = normalize(question);
    const reply = (text, dishes = []) => ({ text, dishes });
    if (!menu.length) return reply('还没有可点的菜，请稍后再试或询问店员。');
    if (/过敏|忌口|无麸|无糖|纯素|素食|吃素|含不含|不吃(蛋|鱼|肉|牛|猪)|花生|海鲜|清真/.test(q)) {
      return reply('我只能查到菜单上的信息。如果有过敏或饮食禁忌，请先向店员确认配料和加工方式。');
    }
    if (/怎么.{0,2}(取餐|下单|点单|打包|付款|支付)|取餐码/.test(q)) {
      return reply('点菜品旁的“＋”，再点“去结算”。选堂食或打包，核对后提交订单。到店付款，凭取餐号取餐。');
    }
    const budget = findBudget(q);
    const mild = /不(要|爱|吃|能吃|想吃|能|怎么)?太?辣|免辣|无辣|别辣|清淡/.test(q);
    const spicy = !mild && q.includes('辣');
    const light = /清爽|凉快|清凉/.test(q);
    const cheap = /便宜|省钱|实惠|划算|低价|经济/.test(q);
    const match = menu.map(item => mentions(item, q));
    const score = Math.max(...match);
    const category = [...new Set(menu.map(d => d.category))].find(cat => q.includes(normalize(cat)));
    const tag = menu.flatMap(d => d.tags).find(t => t.length > 1 && q.includes(t) && !/辣|清爽|招牌/.test(t));
    const type = category || (/饮品|饮料|喝|口渴|热饮|冷饮|冰饮/.test(q) ? '饮品' :
      /小食|小吃|配菜|小菜|凉菜|配点|搭配/.test(q) ? '小吃' :
      /面|主食|一碗|饿/.test(q) ? '招牌面' : '');
    const focus = score ? menu.filter((_, i) => match[i] === score) :
      type ? menu.filter(d => d.category === type || (type === '招牌面' && /面/.test(d.name))) : menu;
    if (/售罄|卖完|沽清/.test(q)) {
      const unavailable = focus.filter(d => d.soldOut).map(d => d.name);
      return reply(unavailable.length ? '目前已售罄的有' + unavailable.join('、') + '。' : '这些菜暂时没有售罄的。');
    }
    if (score && focus.every(d => d.soldOut)) {
      return reply(focus.map(d => d.name).join('、') + '已售罄了。可以问我“还有什么推荐”。');
    }
    let choices = focus.filter(d => !d.soldOut && (budget === null || d.price <= budget));
    if (mild) choices = choices.filter(d => d.tags.some(tag => /不辣|无辣|免辣/.test(tag)));
    if (spicy) choices = choices.filter(d => d.tags.some(tag => /辣/.test(tag) && !/不辣|无辣|免辣/.test(tag)));
    if (light) choices = choices.filter(d => d.tags.includes('清爽'));
    if (tag) choices = choices.filter(d => d.tags.includes(tag));
    if (/冰的|冷饮/.test(q)) choices = choices.filter(d => d.tags.includes('冰饮'));
    if (!choices.length) {
      return reply('没有找到符合条件的在售菜品。可以换个预算、口味或菜名再问我。');
    }
    const generic = /推荐|招牌|好吃|特色|想吃|点什么|吃什么|随便|菜单|有啥|有什么|哪些|菜品|你好|看看|都有什么/.test(q);
    if (!generic && !score && !type && !tag && !mild && !spicy && !light && !cheap && budget === null) {
      return reply('我可以帮你查菜名、价格和口味。试试问“炸酱面多少钱”或“20 元以内有什么”。');
    }
    if (cheap) choices.sort((a,b) => a.price - b.price);
    if (/菜单|有哪些|都有什么/.test(q)) return reply('下面是符合条件的在售菜品，点“＋”就能加到购物袋。', choices);
    if (score) return reply('菜单里找到了这些，下面有价格和介绍。', choices.slice(0, 3));
    const bounds = [];
    if (mild) bounds.push('标注不辣');
    if (spicy) bounds.push('带辣味');
    if (light) bounds.push('清爽');
    if (budget !== null) bounds.push('每份在预算内');
    const hint = bounds.length ? '这些' + (type || '菜品') + bounds.join('，') + '。' :
      cheap ? '按单价从低到高，看看这几样。' : '可以试试' + choices[0].name + '。';
    return reply(hint, choices.slice(0, 3));
  };
})();
