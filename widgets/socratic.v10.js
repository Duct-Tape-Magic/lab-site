/* Socratic tutor widget for the Lab Site (docs/SOCRATIC.md, docs/WIDGETS.md).
   Loaded on demand the first time a signed-in student taps Start on a \widget[type=socratic, bank=…] block, and registers
   window.LabWidgets.socratic = { mount(stage, ctx) → { stop } }.
   The host (index.html) owns Start/Stop and the idle/running/failed states. This file draws the conversation and talks to the
   site's server function through ctx.call(payload, onDelta): resume → start → turn … → end. The server holds the problem bank,
   the prompt and the API key; this file keeps nothing of its own (no localStorage) and sends nothing anywhere else.
   Bare on purpose: the conversation, a text box, Send, End session, Skip this problem, Report a problem (a small box that sends a
   note to the teacher), one progress line, and a warning line when the owner's weekly allowance is running low. Text only.
   (v2: the I'm stuck button is gone; students say so in their own words. v3: Skip and Report a problem. v4: progress is counted in topics credited, not problems. v5: everything under the conversation sits in one .soc-dock, so the host's full-page layout can pin it to the bottom. v6: a block with no bank says so in its own words.)
   ctx: { opts, labId, text(key), fmt(key, vars), call(payload, onDelta, onStatus) → Promise, renderMath(node), updated(), fail(why) }
   v7: the answer box takes the cursor only when no other field has it.
   v8: a session opens with a Start session button and the bank's written opening (the server's start action no longer calls the tutor);
       ctx.begin says the person already pressed the host's Start, so the session opens without a second button.
   v9: Start a new session empties the page at once and opens the new session directly; the ended session is never shown again under it.
   v10: a model menu (only when this account may use more than one model; the choice goes with each message, so it can change mid-chat), and
       replies written by the model on the owner's computer: they can wait in line and take a while, survive a reload, and can be called off.
   New version → new filename (socratic.v11.js) and update WIDGETS.socratic.file in index.html. */
(function () {
  'use strict';
  var W = window.LabWidgets = window.LabWidgets || {};
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function el(html) { var d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; }

  W.socratic = {
    mount: function (stage, ctx) {
      var opts = ctx.opts || {}, t = function (k) { return ctx.text(k); };
      var bank = String(opts.bank || '').trim();
      var session = null, total = 0, busy = false, stopped = false, limited = false, models = [], model = '', timer = 0;
      var box = stage.closest('.lt-widget');

      stage.innerHTML = '<div class="soc">' +
        '<div class="soc-start" data-role="startbox" hidden><button type="button" class="btn-small btn-primary-small" data-role="start">' + esc(t('socStart')) + '</button></div>' +
        '<div class="soc-log" data-role="log"></div>' +
        '<div class="soc-dock" data-role="dock">' +
        '<div class="soc-warn" data-role="warn" hidden></div>' +
        '<div class="soc-note" data-role="note" hidden></div>' +
        '<div class="soc-input"><textarea rows="2" data-role="input" placeholder="' + esc(t('socPlaceholder')) + '"></textarea><button type="button" class="btn-small btn-primary-small" data-role="send">' + esc(t('socSend')) + '</button></div>' +
        '<div class="soc-foot"><button type="button" class="btn-small" data-role="end">' + esc(t('socEnd')) + '</button><button type="button" class="btn-small" data-role="skip">' + esc(t('socSkip')) + '</button><button type="button" class="btn-small" data-role="report">' + esc(t('socReportButton')) + '</button><button type="button" class="btn-small" data-role="again" hidden>' + esc(t('socAgain')) + '</button><button type="button" class="btn-small" data-role="cancel" hidden>' + esc(t('socCancel')) + '</button><select class="soc-model" data-role="model" aria-label="' + esc(t('socModel')) + '" title="' + esc(t('socModel')) + '" hidden></select><span class="soc-progress" data-role="progress"></span></div>' +
        '<div class="soc-report" data-role="reportbox" hidden><div class="soc-note">' + esc(t('socReportIntro')) + '</div><textarea rows="3" maxlength="2000" data-role="reporttext" placeholder="' + esc(t('socReportPlaceholder')) + '"></textarea><div class="soc-report-actions"><button type="button" class="btn-small btn-primary-small" data-role="reportsend">' + esc(t('socReportSend')) + '</button><span class="soc-note" data-role="reportstatus"></span></div></div>' +
        '</div>' +   /* .soc-dock */
        '</div>';
      var q = function (r) { return stage.querySelector('[data-role="' + r + '"]'); };
      var log = q('log'), input = q('input'), note = q('note'), warn = q('warn'), dock = q('dock'), startbox = q('startbox'), menu = q('model');
      // Three looks: 'wait' (nothing yet, while the server says whether a session is open), 'start' (only the Start session button), 'chat'.
      function mode(m) { startbox.hidden = m !== 'start'; log.hidden = m !== 'chat'; dock.hidden = m !== 'chat'; }

      function setNote(text, cls) { if (!text) { note.hidden = true; return; } note.className = cls || 'soc-note'; note.textContent = text; note.hidden = false; }
      function setWarn(text) { if (!text) { warn.hidden = true; return; } warn.textContent = text; warn.hidden = false; }
      function setBusy(b) { busy = b; input.disabled = b || limited || !session || !!(session && session.ended); q('send').disabled = input.disabled; q('end').disabled = b || !session || !!(session && session.ended); q('skip').disabled = input.disabled || !(session && session.progress && session.progress.posed > 0); q('report').disabled = !session; menu.disabled = b; if (!b) q('cancel').hidden = true; }
      /* ----- the model menu ----- */
      function entry(id) { for (var i = 0; i < models.length; i++) if (models[i].id === id) return models[i]; return null; }
      function isLocal() { var m = entry(model); return !!(m && m.local); }
      function offline() { var m = entry(model); return !!(m && m.offline); }
      function takeMenu(res, keep) {   // every answer from the server says what this account may use and whether the computer behind the local model is on
        if (!res || !res.models) return;
        models = res.models; if (!(keep && entry(model))) model = res.model || (models[0] && models[0].id) || '';
        menu.innerHTML = models.map(function (m) { return '<option value="' + esc(m.id) + '"' + (m.id === model ? ' selected' : '') + '>' + esc(m.offline ? ctx.fmt('socModelOffline', { model: m.label }) : m.label) + '</option>'; }).join('');
        menu.hidden = models.length < 2;
      }
      function refreshMenu() {
        if (stopped || busy || !session || session.ended || !models.some(function (m) { return m.local; })) return;
        ctx.call({ action: 'models', model: model }).then(function (res) { if (!stopped && !busy) takeMenu(res, true); }, function () { /* the next look will tell */ });
      }
      function readAhead() { if (session && !session.ended && isLocal() && !offline()) ctx.call({ action: 'warm', session_id: session.id }).catch(function () { /* only a head start */ }); }
      menu.addEventListener('change', function () {
        model = menu.value; setNote(offline() ? t('socOffline') : '');
        if (limited === 'site') { limited = false; setBusy(false); if (!session) mode('start'); }   // the daily ceiling stops the paid models only; the server has the last word
        readAhead();
      });
      menu.addEventListener('mousedown', refreshMenu);
      timer = setInterval(function () { if (!stage.isConnected) { clearInterval(timer); return; } if (document.visibilityState === 'visible') refreshMenu(); }, 60000);

      function progress() {   // topics credited out of the bank's topics; the problem count is detail. The bank is a pool, never a set to finish.
        var p = session && session.progress; if (!p) { q('progress').textContent = ''; return; }
        total = p.topics_total || total; if (box && total) box.dataset.socTotal = String(total);
        q('progress').textContent = ctx.fmt('socProgress', { topics: p.topics || 0, total: total, posed: p.posed, credited: p.credited });
        if (p.all_done && !(session && session.ended)) setNote(t('socAllDone'), 'soc-ok');
      }
      function bubble(role, text, pending) {
        var b = el('<div class="soc-msg ' + (role === 'assistant' ? 'tutor' : 'me') + (pending ? ' pending' : '') + '"></div>');
        b.textContent = text || ''; log.appendChild(b); log.scrollTop = log.scrollHeight; return b;
      }
      function finish(b, text) { b.classList.remove('pending'); b.textContent = text || ''; try { ctx.renderMath(b); } catch (e) { /* ignore */ } log.scrollTop = log.scrollHeight; }
      function hidePartialState(s) { return String(s || '').replace(/\s*<<[\s\S]*$/, ''); }   // the hidden state line may be half-streamed
      function renderSession(s) {
        session = s; log.innerHTML = '';
        (s.messages || []).forEach(function (m) { finish(bubble(m.role, ''), m.text); });
        if (s.ended && s.summary && !(s.messages || []).some(function (m) { return m.role === 'assistant' && m.text === s.summary; })) finish(bubble('assistant', ''), s.summary);
        progress(); afterTurn(s.ended);
      }
      function focusFree() { var a = document.activeElement; return !a || a === document.body || stage.contains(a); }   // never take the cursor from another field the person is typing in
      function afterTurn(ended) {
        q('again').hidden = !ended; q('end').hidden = !!ended; q('skip').hidden = !!ended; input.parentElement.hidden = !!ended;
        if (ended) setNote(t('socEnded'), 'soc-ok');
        setBusy(false); if (!ended && !limited && focusFree()) input.focus({ preventScroll: true });
      }
      function applyMeta(res) {
        if (!res) return;
        takeMenu(res);
        if (res.limit === 'no-access') { limited = true; setNote(t('socNotOpen')); setWarn(''); setBusy(false); q('again').hidden = true; return true; }
        if (res.limit === 'limit') { limited = true; setNote(t('socLimit')); setWarn(''); setBusy(false); return true; }
        if (res.limit === 'site-limit') { limited = 'site'; setNote(t('socSiteLimit')); setWarn(''); setBusy(false); return true; }
        setWarn(res.warn || '');
        return false;
      }

      // One reply, however long it takes. A local reply outlives a single request: the server then answers "pending" and this asks again,
      // and after a dropped connection it looks for the same reply instead of sending the message twice.
      function streamed(payload) {
        var pending = bubble('assistant', t('socThinking'), true), raw = '', wait = t('socThinking'), tries = 0, queued = payload.action === 'job';
        if (payload.action !== 'job') payload.model = model || undefined;
        function show() { pending.textContent = hidePartialState(raw) || wait; log.scrollTop = log.scrollHeight; }
        function onStatus(st) {
          if (st.restart) { raw = ''; show(); return; }
          queued = true; q('cancel').hidden = st.state !== 'queued' && st.state !== 'running';
          wait = !st.online ? t('socOfflineWait') : st.ahead > 0 ? ctx.fmt('socQueued', { n: st.ahead }) : st.phase === 'loading' ? t('socLoading') : st.read != null && st.read < 100 ? ctx.fmt('socReading', { n: st.read }) : t('socThinking');
          if (!raw) show();
        }
        function ask(p) {
          raw = '';
          return ctx.call(p, function (delta) { raw += delta; tries = 0; show(); }, onStatus).then(function (res) {
            if (!stopped && res && res.pending) return ask({ action: 'job', session_id: session.id, job_id: res.pending });
            return res;
          }, function (e) {
            if (stopped || !queued || !session || tries++ > 5 || !/fetch|network|load failed|no reply|HTTP 5/i.test(e.message || '')) throw e;
            return new Promise(function (r) { setTimeout(r, 3000); }).then(function () { return ask({ action: 'job', session_id: session.id }); });
          });
        }
        return ask(payload).then(function (res) {
            if (stopped) return res;
            if (res && (res.limit || res.offline)) { pending.remove(); if (res.offline) { takeMenu(res); setNote(t('socOffline')); setBusy(false); } else applyMeta(res); return res; }
            if (res && res.session && (res.cancelled || !res.message)) { renderSession(res.session); applyMeta(res); return res; }
            finish(pending, res && res.message ? res.message.text : hidePartialState(raw));
            if (res && res.session) session = res.session;
            progress(); applyMeta(res); try { ctx.updated(); } catch (e) { /* ignore */ }
            return res;
          }, function (e) { pending.remove(); setNote(t('socError')); setBusy(false); throw e; });
      }
      q('cancel').addEventListener('click', function () {   // stop waiting for the owner's computer: the words go back into the box, ready for another model
        if (!session) return; var btn = q('cancel'); btn.disabled = true;
        ctx.call({ action: 'cancel', session_id: session.id }).then(function (res) { btn.disabled = false; if (res && res.cancelled && res.text && !input.value) input.value = res.text; }, function () { btn.disabled = false; });
      });

      function failed() { mode('chat'); setNote(t('socError')); setBusy(false); ctx.fail && ctx.fail('failed'); }
      // Opens the session. The server answers with the bank's written opening and its question about what the student already knows;
      // the tutor itself is first called when the student replies, so pressing Start costs nothing.
      function begin() {
        session = null; log.innerHTML = ''; q('progress').textContent = ''; setWarn('');   // nothing of an earlier session stays on the page while the new one opens
        mode('chat'); setBusy(true); setNote(t('socThinking'));
        ctx.call({ action: 'start', bank_id: bank, model: model || undefined }).then(function (res) {
          if (stopped) return;
          if (applyMeta(res)) return;
          setNote('');
          if (!res || !res.session) throw new Error('no session');
          renderSession(res.session); readAhead(); try { ctx.updated(); } catch (e) { /* ignore */ }
        }).catch(function () { if (!stopped) failed(); });
      }
      function boot(go) {   // go: someone already pressed a start button, so a missing session is opened at once
        if (!bank) { mode('chat'); setNote(t('socNoBank')); setBusy(true); return; }   // the Builder warns about this; the words here are the tutor's own, not the table-widget note
        mode('wait'); setBusy(true);
        ctx.call({ action: 'resume', bank_id: bank }).then(function (res) {
          if (stopped) return;
          total = res.topics_total || 0; if (box && total) box.dataset.socTotal = String(total);
          if (applyMeta(res)) { mode('chat'); return; }
          setNote('');
          if (res.session) {
            mode('chat'); renderSession(res.session);
            if (res.job) { setBusy(true); streamed({ action: 'job', session_id: session.id, job_id: res.job }).then(function () { afterTurn(session && session.ended); }).catch(function () {}); }   // a reply was still being written when the page was left
            else readAhead();
            return;
          }
          if (go) begin(); else mode('start');
        }).catch(function () { if (!stopped) failed(); });
      }
      q('start').addEventListener('click', function () { if (!startbox.hidden) begin(); });
      function send(text) {
        text = String(text || '').trim(); if (!text || busy || !session || session.ended || limited) return;
        var mine = bubble('user', text), back = function () { mine.remove(); if (!input.value) input.value = text; };   // no reply, so the words go back into the box
        input.value = ''; setBusy(true); setNote('');
        streamed({ action: 'turn', session_id: session.id, text: text }).then(function (r) { if (r && (r.limit || r.offline)) back(); else if (r) afterTurn(session && session.ended); }).catch(back);
      }
      q('send').addEventListener('click', function () { send(input.value); });
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); } });
      q('end').addEventListener('click', function () {
        if (busy || !session || session.ended) return;
        setBusy(true); setNote('');
        streamed({ action: 'end', session_id: session.id }).then(function (r) { if (r && r.session) { session = r.session; afterTurn(session.ended); } }).catch(function () {});
      });
      q('skip').addEventListener('click', function () {   // gives up the problem in play; the server records it as skipped and the tutor moves on
        if (busy || !session || session.ended || limited) return;
        setBusy(true); setNote('');
        streamed({ action: 'skip', session_id: session.id }).then(function (r) { if (r && !r.limit && !r.offline) afterTurn(session && session.ended); }).catch(function () {});
      });
      var rbox = q('reportbox'), rtext = q('reporttext'), rstatus = q('reportstatus');
      q('report').addEventListener('click', function () { rbox.hidden = !rbox.hidden; rstatus.textContent = ''; rstatus.className = 'soc-note'; if (!rbox.hidden) rtext.focus({ preventScroll: true }); });
      q('reportsend').addEventListener('click', function () {   // a note to the teacher about this problem; stored with the session and posted to the lab's help thread
        var note = String(rtext.value || '').trim(); if (!note || !session) { rtext.focus(); return; }
        q('reportsend').disabled = true; rstatus.textContent = '…'; rstatus.className = 'soc-note';
        ctx.call({ action: 'report', session_id: session.id, note: note }).then(function () {
          rtext.value = ''; rstatus.textContent = t('socReportSent'); rstatus.className = 'soc-ok'; q('reportsend').disabled = false;
        }, function () { rstatus.textContent = t('socReportError'); rstatus.className = 'soc-warn'; q('reportsend').disabled = false; });
      });
      q('again').addEventListener('click', function () {   // the old session leaves the page with this click; the server's start hands back an open session if there is one, so no resume call is needed first
        if (busy) return; q('again').hidden = true; input.parentElement.hidden = false; q('end').hidden = false; q('skip').hidden = false; rbox.hidden = true; input.value = '';
        begin(); if (box && box.hasAttribute('data-fullpage')) window.scrollTo(0, 0);   // the full-page tutor scrolls the page itself, so go back to the top of the now-empty page
      });

      setBusy(true); boot(!!ctx.begin);
      return { stop: function () { stopped = true; clearInterval(timer); } };
    },
  };
})();
