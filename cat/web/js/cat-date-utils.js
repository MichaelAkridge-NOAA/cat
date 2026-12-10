/* ================================================
   CAT - Date formatting (one format everywhere)
   Display:  YYYY-MM-DD HH:mm  (user's local time)
   Date-only: YYYY-MM-DD
   Stored values stay ISO-8601 UTC; only display goes through here.
   ================================================ */
(function () {
  function pad(n) { return String(n).padStart(2, '0'); }

  // Accepts a Date, epoch ms, ISO string, or a US "M/D/YYYY" survey date.
  function toDate(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === 'number') { const d = new Date(v); return isNaN(d.getTime()) ? null : d; }
    const s = String(v).trim();
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (us) {
      const d = new Date(+us[3], +us[1] - 1, +us[2]);
      return isNaN(d.getTime()) ? null : d;
    }
    // Bare YYYY-MM-DD is a calendar date: parse as local, not UTC midnight
    // (new Date('2026-12-05') would show Dec 4 west of Greenwich).
    const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (ymd) return new Date(+ymd[1], +ymd[2] - 1, +ymd[3]);
    // "YYYY-MM-DD HH:MM:SS" (Python str(datetime), no zone) -> treat as UTC like the API.
    const py = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(:\d{2}(\.\d+)?)?)$/.exec(s);
    const d = new Date(py ? py[1] + 'T' + py[2] + 'Z' : s);
    return isNaN(d.getTime()) ? null : d;
  }

  function catFormatDate(v) {
    const d = toDate(v);
    if (!d) return v == null ? '' : String(v);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function catFormatDateTime(v) {
    const d = toDate(v);
    if (!d) return v == null ? '' : String(v);
    return catFormatDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function catFormatTime(v, withSeconds) {
    const d = toDate(v);
    if (!d) return v == null ? '' : String(v);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + (withSeconds ? ':' + pad(d.getSeconds()) : '');
  }

  window.catParseDate = toDate;
  window.catFormatDate = catFormatDate;
  window.catFormatDateTime = catFormatDateTime;
  window.catFormatTime = catFormatTime;
})();
