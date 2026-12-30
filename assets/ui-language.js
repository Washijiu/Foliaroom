/* Shared interface language (options panel, search surfaces, back link,
   download label and index chrome).  The reading text keeps its own language;
   <html lang> is never changed here.  An explicit choice is remembered in
   localStorage under library-language; without one, navigator.languages is
   followed, falling back to English.  Loaded after the page's search script
   so the custom event reaches its live label refresh handler. */
(function () {
  'use strict';
  var LANGS = [{"code":"zh-CN","glyph":"中","name":"简体中文"},{"code":"ja","glyph":"日","name":"日本語"},{"code":"ko","glyph":"한","name":"한국어"},{"code":"en","glyph":"ENG","name":"English"},{"code":"de","glyph":"DEU","name":"Deutsch"},{"code":"fr","glyph":"FRA","name":"Français"},{"code":"ru","glyph":"РУС","name":"Русский"},{"code":"es","glyph":"ESP","name":"Español"},{"code":"it","glyph":"ITA","name":"Italiano"}];
  var TEXT = {
    "zh-CN": {
      options:"选项", themeDark:"切换到深色模式", themeLight:"切换到浅色模式",
      fontTitle:"调整字体", fontLabel:"字体", fontNames:["黑体","楷体","宋体","明体"],
      sizeTitle:"调整字号", sizeLabel:"字号", languageTitle:"语言", languageLabel:"界面语言",
      download:"下载本书",
      search:{placeholder:"搜索正文",clear:"清空搜索",results:"正文搜索结果",close:"收起搜索结果",empty:"没有找到匹配的段落",summaryOne:"找到 {n} 条结果",summaryMany:"找到 {n} 条结果",occurrence:"{n} 处",heading:"标题"},
      backBook:"返回目录", backIndex:"返回书库",
      indexChrome:{lede:"收录著作原文与 AI 中译的书库，按作者查阅",headingDeOrig:"德语原文",headingEnOrig:"英语原文",headingZhTrans:"中文翻译"},
      authors:{"Hegel":"黑格尔","Bruce Fink":"布鲁斯·芬克","Charles Melman":"查尔斯·梅尔曼"},
      indexSearch:{
        authors:{placeholder:"搜索作者或书目",clear:"清空搜索",results:"搜索结果",close:"收起搜索结果",empty:"没有找到匹配的作者或书目",summaryOne:"找到 {n} 条结果",summaryMany:"找到 {n} 条结果",heading:"作者与书目"},
        books:{placeholder:"搜索作品",clear:"清空搜索",results:"作品搜索结果",close:"收起搜索结果",empty:"没有找到匹配的作品",summaryOne:"找到 {n} 部作品",summaryMany:"找到 {n} 部作品",heading:"作品"}
      }
    },
    "ja": {
      options:"オプション", themeDark:"ダークモードに切り替える", themeLight:"ライトモードに切り替える",
      fontTitle:"フォント設定", fontLabel:"フォント", fontNames:["Heiti","Kaiti","Songti","Mingti"],
      sizeTitle:"文字サイズ", sizeLabel:"文字サイズ", languageTitle:"言語", languageLabel:"表示言語",
      download:"この本をダウンロード",
      search:{placeholder:"本文を検索",clear:"検索をクリア",results:"本文の検索結果",close:"検索結果を閉じる",empty:"一致する箇所が見つかりません",summaryOne:"1件の結果",summaryMany:"{n}件の結果",occurrence:"{n}件",heading:"見出し"},
      backBook:"目次に戻る", backIndex:"書庫に戻る",
      indexChrome:{lede:"原著とAI中国語訳を収録したデジタル書庫（著者別）",headingDeOrig:"ドイツ語原著",headingEnOrig:"英語原著",headingZhTrans:"中国語訳"},
      authors:{"Hegel":"ヘーゲル","Bruce Fink":"ブルース・フィンク","Charles Melman":"シャルル・メルマン"},
      indexSearch:{
        authors:{placeholder:"著者・書名を検索",clear:"検索をクリア",results:"検索結果",close:"検索結果を閉じる",empty:"一致する著者・書名が見つかりません",summaryOne:"1件の結果",summaryMany:"{n}件の結果",heading:"著者・書名"},
        books:{placeholder:"作品を検索",clear:"検索をクリア",results:"作品の検索結果",close:"検索結果を閉じる",empty:"一致する作品が見つかりません",summaryOne:"作品1件",summaryMany:"{n}件の作品",heading:"作品"}
      }
    },
    "ko": {
      options:"옵션", themeDark:"다크 모드로 전환", themeLight:"라이트 모드로 전환",
      fontTitle:"글꼴 설정", fontLabel:"글꼴", fontNames:["Heiti","Kaiti","Songti","Mingti"],
      sizeTitle:"글자 크기", sizeLabel:"글자 크기", languageTitle:"언어", languageLabel:"인터페이스 언어",
      download:"이 책 다운로드",
      search:{placeholder:"본문 검색",clear:"검색어 지우기",results:"본문 검색 결과",close:"검색 결과 닫기",empty:"일치하는 내용을 찾지 못했습니다",summaryOne:"결과 1개",summaryMany:"결과 {n}개",occurrence:"{n}곳",heading:"제목"},
      backBook:"목차로 돌아가기", backIndex:"서재로 돌아가기",
      indexChrome:{lede:"저작 원문과 AI 중국어 번역을 수록한 디지털 서고 (저자별)",headingDeOrig:"독일어 원문",headingEnOrig:"영어 원문",headingZhTrans:"중국어 번역"},
      authors:{"Hegel":"헤겔","Bruce Fink":"브루스 핑크","Charles Melman":"샤를 멜만"},
      indexSearch:{
        authors:{placeholder:"저자 또는 도서 검색",clear:"검색어 지우기",results:"검색 결과",close:"검색 결과 닫기",empty:"일치하는 저자나 도서가 없습니다",summaryOne:"결과 1개",summaryMany:"결과 {n}개",heading:"저자 및 도서"},
        books:{placeholder:"작품 검색",clear:"검색어 지우기",results:"작품 검색 결과",close:"검색 결과 닫기",empty:"일치하는 작품을 찾지 못했습니다",summaryOne:"작품 1편",summaryMany:"작품 {n}편",heading:"작품"}
      }
    },
    "en": {
      options:"Options", themeDark:"Switch to dark mode", themeLight:"Switch to light mode",
      fontTitle:"Font settings", fontLabel:"Font", fontNames:["Heiti","Kaiti","Songti","Mingti"],
      sizeTitle:"Text size", sizeLabel:"Size", languageTitle:"Language", languageLabel:"Interface language",
      download:"Download this book",
      search:{placeholder:"Search the text",clear:"Clear search",results:"Text search results",close:"Close search results",empty:"No matching passages found",summaryOne:"1 result found",summaryMany:"{n} results found",occurrence:"{n}×",heading:"Heading"},
      backBook:"Back to the index", backIndex:"Back to the library",
      indexChrome:{lede:"Original works and AI Chinese translations, arranged by author",headingDeOrig:"German originals",headingEnOrig:"English originals",headingZhTrans:"Chinese translations"},
      authors:{"Hegel":"Hegel","Bruce Fink":"Bruce Fink","Charles Melman":"Charles Melman"},
      indexSearch:{
        authors:{placeholder:"Search authors or books",clear:"Clear search",results:"Search results",close:"Close search results",empty:"No matching authors or books found",summaryOne:"1 result found",summaryMany:"{n} results found",heading:"Authors & books"},
        books:{placeholder:"Search books",clear:"Clear search",results:"Book search results",close:"Close search results",empty:"No matching books found",summaryOne:"1 book found",summaryMany:"{n} books found",heading:"Books"}
      }
    },
    "de": {
      options:"Optionen", themeDark:"Zum dunklen Modus wechseln", themeLight:"Zum hellen Modus wechseln",
      fontTitle:"Schrifteinstellungen", fontLabel:"Schriftart", fontNames:["Heiti","Kaiti","Songti","Mingti"],
      sizeTitle:"Schriftgröße", sizeLabel:"Schriftgröße", languageTitle:"Sprache", languageLabel:"Anzeigesprache",
      download:"Dieses Buch herunterladen",
      search:{placeholder:"Im Text suchen",clear:"Suche leeren",results:"Suchergebnisse im Text",close:"Suchergebnisse schließen",empty:"Keine passenden Textstellen gefunden",summaryOne:"1 Treffer gefunden",summaryMany:"{n} Treffer gefunden",occurrence:"{n} Mal",heading:"Überschrift"},
      backBook:"Zurück zur Übersicht", backIndex:"Zurück zur Bibliothek",
      indexChrome:{lede:"Originaltexte und chinesische KI-Übersetzungen, nach Autoren geordnet",headingDeOrig:"Deutsche Originaltexte",headingEnOrig:"Englische Originaltexte",headingZhTrans:"Chinesische Übersetzungen"},
      authors:{"Hegel":"Hegel","Bruce Fink":"Bruce Fink","Charles Melman":"Charles Melman"},
      indexSearch:{
        authors:{placeholder:"Autoren oder Bücher suchen",clear:"Suche leeren",results:"Suchergebnisse",close:"Suchergebnisse schließen",empty:"Keine passenden Autoren oder Bücher gefunden",summaryOne:"1 Treffer gefunden",summaryMany:"{n} Treffer gefunden",heading:"Autoren & Bücher"},
        books:{placeholder:"Bücher suchen",clear:"Suche leeren",results:"Büchersuchergebnisse",close:"Suchergebnisse schließen",empty:"Keine passenden Bücher gefunden",summaryOne:"1 Buch gefunden",summaryMany:"{n} Bücher gefunden",heading:"Bücher"}
      }
    },
    "fr": {
      options:"Options", themeDark:"Passer au mode sombre", themeLight:"Passer au mode clair",
      fontTitle:"Paramètres de police", fontLabel:"Police", fontNames:["Heiti","Kaiti","Songti","Mingti"],
      sizeTitle:"Taille du texte", sizeLabel:"Taille", languageTitle:"Langue", languageLabel:"Langue de l’interface",
      download:"Télécharger ce livre",
      search:{placeholder:"Rechercher dans le texte",clear:"Effacer la recherche",results:"Résultats de recherche dans le texte",close:"Fermer les résultats",empty:"Aucun passage correspondant",summaryOne:"1 résultat trouvé",summaryMany:"{n} résultats trouvés",occurrence:"{n} fois",heading:"Titre"},
      backBook:"Retour au sommaire", backIndex:"Retour à la bibliothèque",
      indexChrome:{lede:"Œuvres originales et traductions chinoises par IA, classées par auteur",headingDeOrig:"Textes originaux allemands",headingEnOrig:"Textes originaux anglais",headingZhTrans:"Traductions chinoises"},
      authors:{"Hegel":"Hegel","Bruce Fink":"Bruce Fink","Charles Melman":"Charles Melman"},
      indexSearch:{
        authors:{placeholder:"Rechercher auteurs ou livres",clear:"Effacer la recherche",results:"Résultats de recherche",close:"Fermer les résultats",empty:"Aucun auteur ni livre correspondant",summaryOne:"1 résultat trouvé",summaryMany:"{n} résultats trouvés",heading:"Auteurs et livres"},
        books:{placeholder:"Rechercher des livres",clear:"Effacer la recherche",results:"Résultats de recherche de livres",close:"Fermer les résultats",empty:"Aucun livre correspondant",summaryOne:"1 livre trouvé",summaryMany:"{n} livres trouvés",heading:"Livres"}
      }
    },
    "ru": {
      options:"Параметры", themeDark:"Перейти в тёмную тему", themeLight:"Перейти в светлую тему",
      fontTitle:"Настройки шрифта", fontLabel:"Шрифт", fontNames:["Heiti","Kaiti","Songti","Mingti"],
      sizeTitle:"Размер текста", sizeLabel:"Размер", languageTitle:"Язык", languageLabel:"Язык интерфейса",
      download:"Скачать эту книгу",
      search:{placeholder:"Поиск по тексту",clear:"Очистить поиск",results:"Результаты поиска по тексту",close:"Закрыть результаты",empty:"Подходящие фрагменты не найдены",summaryOne:"Найдено 1 совпадение",summaryMany:"Найдено совпадений: {n}",occurrence:"{n}×",heading:"Заголовок"},
      backBook:"Назад к содержанию", backIndex:"Назад в библиотеку",
      indexChrome:{lede:"Оригиналы и переводы на китайский язык (ИИ), сгруппированные по авторам",headingDeOrig:"Немецкие оригиналы",headingEnOrig:"Английские оригиналы",headingZhTrans:"Китайские переводы"},
      authors:{"Hegel":"Гегель","Bruce Fink":"Брюс Финк","Charles Melman":"Шарль Мельман"},
      indexSearch:{
        authors:{placeholder:"Поиск авторов или книг",clear:"Очистить поиск",results:"Результаты поиска",close:"Закрыть результаты",empty:"Подходящие авторы или книги не найдены",summaryOne:"Найдено 1 совпадение",summaryMany:"Найдено совпадений: {n}",heading:"Авторы и книги"},
        books:{placeholder:"Поиск книг",clear:"Очистить поиск",results:"Результаты поиска книг",close:"Закрыть результаты",empty:"Подходящие книги не найдены",summaryOne:"Найдена 1 книга",summaryMany:"Найдено книг: {n}",heading:"Книги"}
      }
    },
    "es": {
      options:"Opciones", themeDark:"Cambiar al modo oscuro", themeLight:"Cambiar al modo claro",
      fontTitle:"Ajustes de fuente", fontLabel:"Fuente", fontNames:["Heiti","Kaiti","Songti","Mingti"],
      sizeTitle:"Tamaño del texto", sizeLabel:"Tamaño", languageTitle:"Idioma", languageLabel:"Idioma de la interfaz",
      download:"Descargar este libro",
      search:{placeholder:"Buscar en el texto",clear:"Borrar búsqueda",results:"Resultados de búsqueda en el texto",close:"Cerrar resultados",empty:"No se encontraron pasajes coincidentes",summaryOne:"Se encontró 1 resultado",summaryMany:"Se encontraron {n} resultados",occurrence:"{n} veces",heading:"Título"},
      backBook:"Volver al índice", backIndex:"Volver a la biblioteca",
      indexChrome:{lede:"Obras originales y traducciones al chino por IA, organizadas por autor",headingDeOrig:"Originales en alemán",headingEnOrig:"Originales en inglés",headingZhTrans:"Traducciones al chino"},
      authors:{"Hegel":"Hegel","Bruce Fink":"Bruce Fink","Charles Melman":"Charles Melman"},
      indexSearch:{
        authors:{placeholder:"Buscar autores o libros",clear:"Borrar búsqueda",results:"Resultados de búsqueda",close:"Cerrar resultados",empty:"No se encontraron autores ni libros coincidentes",summaryOne:"Se encontró 1 resultado",summaryMany:"Se encontraron {n} resultados",heading:"Autores y libros"},
        books:{placeholder:"Buscar libros",clear:"Borrar búsqueda",results:"Resultados de búsqueda de libros",close:"Cerrar resultados",empty:"No se encontraron libros coincidentes",summaryOne:"Se encontró 1 libro",summaryMany:"Se encontraron {n} libros",heading:"Libros"}
      }
    },
    "it": {
      options:"Opzioni", themeDark:"Passa alla modalità scura", themeLight:"Passa alla modalità chiara",
      fontTitle:"Impostazioni del carattere", fontLabel:"Carattere", fontNames:["Heiti","Kaiti","Songti","Mingti"],
      sizeTitle:"Dimensione del testo", sizeLabel:"Dimensione", languageTitle:"Lingua", languageLabel:"Lingua dell’interfaccia",
      download:"Scarica questo libro",
      search:{placeholder:"Cerca nel testo",clear:"Cancella la ricerca",results:"Risultati di ricerca nel testo",close:"Chiudi i risultati",empty:"Nessun passaggio corrispondente",summaryOne:"Trovato 1 risultato",summaryMany:"Trovati {n} risultati",occurrence:"{n} volte",heading:"Titolo"},
      backBook:"Torna all’indice", backIndex:"Torna alla biblioteca",
      indexChrome:{lede:"Opere originali e traduzioni cinesi con IA, ordinate per autore",headingDeOrig:"Originali tedeschi",headingEnOrig:"Originali inglesi",headingZhTrans:"Traduzioni cinesi"},
      authors:{"Hegel":"Hegel","Bruce Fink":"Bruce Fink","Charles Melman":"Charles Melman"},
      indexSearch:{
        authors:{placeholder:"Cerca autori o libri",clear:"Cancella la ricerca",results:"Risultati di ricerca",close:"Chiudi i risultati",empty:"Nessun autore o libro corrispondente",summaryOne:"Trovato 1 risultato",summaryMany:"Trovati {n} risultati",heading:"Autori e libri"},
        books:{placeholder:"Cerca libri",clear:"Cancella la ricerca",results:"Risultati di ricerca dei libri",close:"Chiudi i risultati",empty:"Nessun libro corrispondente",summaryOne:"Trovato 1 libro",summaryMany:"Trovati {n} libri",heading:"Libri"}
      }
    }
  };
  var STORAGE_KEY = 'library-language';
  var CODES = LANGS.map(function (item) { return item.code; });
  var root = document.documentElement;

  function match(tag) {
    var value = String(tag || '').toLowerCase();
    if (!value) return null;
    var primary = value.split(/[-_]/)[0];
    if (primary === 'zh') return 'zh-CN';
    return CODES.indexOf(primary) >= 0 && primary !== 'zh-CN' ? primary : null;
  }

  function detect() {
    var prefs = navigator.languages && navigator.languages.length
      ? navigator.languages : [navigator.language || ''];
    for (var i = 0; i < prefs.length; i += 1) {
      var hit = match(prefs[i]);
      if (hit) return hit;
    }
    return null;
  }

  function readStored() {
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      return CODES.indexOf(saved) >= 0 ? saved : null;
    } catch (e) { return null; }
  }

  function label(el, text) {
    if (!el) return;
    el.setAttribute('aria-label', text);
    el.title = text;
  }

  function applyText(code) {
    var text = TEXT[code] || TEXT.en;
    var toolbar = document.getElementById('toolbar-options');
    var optionsBtn = document.getElementById('options-toggle');
    var optionsMenu = document.getElementById('options-menu');
    if (toolbar) toolbar.lang = code;
    label(optionsBtn, text.options);
    if (optionsMenu) optionsMenu.setAttribute('aria-label', text.options);

    var themeBtn = document.getElementById('theme-toggle');
    if (themeBtn) {
      themeBtn.setAttribute('data-label-dark', text.themeDark);
      themeBtn.setAttribute('data-label-light', text.themeLight);
      var dark = root.getAttribute('data-theme') === 'dark';
      label(themeBtn, dark ? text.themeLight : text.themeDark);
    }

    var readingBtn = document.getElementById('reading-toggle');
    var readingPanel = document.getElementById('reading-settings');
    label(readingBtn, text.fontTitle);
    if (readingPanel) readingPanel.setAttribute('aria-label', text.fontTitle);
    var fontGroup = document.querySelector('#reading-settings .reading-fonts');
    if (fontGroup) fontGroup.setAttribute('aria-label', text.fontLabel);
    var fontButtons = document.querySelectorAll('[data-reading-font-option]');
    for (var f = 0; f < fontButtons.length; f += 1) label(fontButtons[f], text.fontNames[f] || '');

    var sizeBtn = document.getElementById('size-toggle');
    var sizePanel = document.getElementById('size-settings');
    label(sizeBtn, text.sizeTitle);
    if (sizePanel) {
      sizePanel.setAttribute('aria-label', text.sizeTitle);
      var sizes = sizePanel.querySelector('.reading-sizes');
      if (sizes) sizes.setAttribute('aria-label', text.sizeLabel);
    }
    var sizeRange = document.getElementById('reading-size-range');
    if (sizeRange) sizeRange.setAttribute('aria-label', text.sizeLabel);

    var languageBtn = document.getElementById('language-toggle');
    var languagePanel = document.getElementById('language-settings');
    var languageList = languagePanel ? languagePanel.querySelector('.language-list') : null;
    label(languageBtn, text.languageTitle);
    if (languagePanel) languagePanel.setAttribute('aria-label', text.languageTitle);
    if (languageList) languageList.setAttribute('aria-label', text.languageLabel);
    var languageOptions = document.querySelectorAll('[data-language-option]');
    for (var l = 0; l < languageOptions.length; l += 1) {
      var option = languageOptions[l];
      var on = option.getAttribute('data-language-option') === code;
      option.setAttribute('aria-checked', on ? 'true' : 'false');
      option.tabIndex = on ? 0 : -1;
    }

    var search = document.querySelector('[data-book-search]');
    if (search) {
      var searchKind = search.getAttribute('data-search-kind');
      var baseLabels = (searchKind === 'authors' || searchKind === 'books') && text.indexSearch
        ? text.indexSearch[searchKind] : text.search;
      var searchLabels = {};
      for (var k in baseLabels) {
        if (Object.prototype.hasOwnProperty.call(baseLabels, k)) searchLabels[k] = baseLabels[k];
      }
      if (searchKind === 'authors' && text.authors) {
        searchLabels.authors = text.authors;
      }
      search.lang = code;
      search.setAttribute('data-labels', JSON.stringify(searchLabels));
      var form = search.querySelector('.book-search-form');
      if (form) form.setAttribute('aria-label', searchLabels.placeholder);
      var formLabel = search.querySelector('.book-search-sr');
      if (formLabel) formLabel.textContent = searchLabels.placeholder;
    }
    var back = document.getElementById('back-link');
    if (back) {
      var backText = document.getElementById('book-title') ? text.backBook : text.backIndex;
      back.title = backText;
      back.setAttribute('aria-label', backText);
      back.lang = code;
    }
    var downloads = document.querySelector('.book-downloads');
    if (downloads) {
      downloads.setAttribute('aria-label', text.download);
      downloads.lang = code;
    }

    // Index chrome (lede and section/group headings)
    if (text.indexChrome) {
      var i18nNodes = document.querySelectorAll('[data-i18n]');
      for (var n = 0; n < i18nNodes.length; n++) {
        var node = i18nNodes[n];
        var key = node.getAttribute('data-i18n');
        var val = text.indexChrome[key];
        if (typeof val === 'string' && val) {
          node.textContent = val;
          if (node.tagName === 'NAV') node.setAttribute('aria-label', val);
        }
      }
      var i18nAria = document.querySelectorAll('[data-i18n-aria]');
      for (var a = 0; a < i18nAria.length; a++) {
        var an = i18nAria[a];
        var ak = an.getAttribute('data-i18n-aria');
        var av = text.indexChrome[ak];
        if (typeof av === 'string' && av) an.setAttribute('aria-label', av);
      }
    }

    // Author names (index headings, aria labels, and author page titles)
    if (text.authors) {
      var authorNodes = document.querySelectorAll('[data-i18n-author]');
      for (var au = 0; au < authorNodes.length; au++) {
        var aNode = authorNodes[au];
        var aKey = aNode.getAttribute('data-i18n-author');
        var aVal = text.authors[aKey];
        if (typeof aVal === 'string' && aVal) aNode.textContent = aVal;
      }
      var authorAriaNodes = document.querySelectorAll('[data-i18n-author-aria]');
      for (var aa = 0; aa < authorAriaNodes.length; aa++) {
        var aaNode = authorAriaNodes[aa];
        var aaKey = aaNode.getAttribute('data-i18n-author-aria');
        var aaVal = text.authors[aaKey];
        if (typeof aaVal === 'string' && aaVal) aaNode.setAttribute('aria-label', aaVal);
      }
      var authorH1 = document.querySelector('h1[data-i18n-author]');
      if (authorH1) {
        var h1Key = authorH1.getAttribute('data-i18n-author');
        var h1Author = text.authors[h1Key] || h1Key;
        var titleGroupKey = authorH1.getAttribute('data-i18n-title-group');
        var titleGroup = titleGroupKey && text.indexChrome ? text.indexChrome[titleGroupKey] : '';
        document.title = (titleGroup ? (h1Author + ' · ' + titleGroup) : h1Author) + ' — Foliaroom';
      }
    }

    document.dispatchEvent(new CustomEvent('foliaroom-ui-language', { detail: { language: code } }));
  }

  var buttons = document.querySelectorAll('[data-language-option]');
  for (var i = 0; i < buttons.length; i += 1) {
    buttons[i].addEventListener('click', function () {
      var code = this.getAttribute('data-language-option');
      if (CODES.indexOf(code) < 0) return;
      try {
        localStorage.setItem(STORAGE_KEY, code);
        root.setAttribute('data-ui-lang-source', 'stored');
      } catch (e) {
        root.setAttribute('data-ui-lang-source', 'manual');
      }
      root.setAttribute('data-ui-lang', code);
      applyText(code);
    });
  }

  var initial = root.getAttribute('data-ui-lang');
  if (CODES.indexOf(initial) < 0) initial = readStored() || detect() || 'en';
  root.setAttribute('data-ui-lang', initial);
  applyText(initial);

  window.addEventListener('languagechange', function () {
    if (readStored()) return;
    var detected = detect();
    var code = detected || 'en';
    root.setAttribute('data-ui-lang', code);
    root.setAttribute('data-ui-lang-source', detected ? 'system' : 'fallback');
    applyText(code);
  });
})();
