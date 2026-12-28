"""
Real-browser smoke test (Chromium via Playwright). Run against a *production-mode* server so the
Content-Security-Policy is active:

    BASE_URL=http://localhost:3140 ADMIN_PASSCODE=... python3 tests/e2e/browser_smoke.py

It seeds an exam through the API, then drives the actual UI as a participant and as the admin,
failing on any CSP violation, uncaught page error, or unexpected failed request.
"""
import json, os, sys, time, urllib.request, http.cookiejar
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE_URL', 'http://localhost:3140')
ADMIN_PASSCODE = os.environ['ADMIN_PASSCODE']
SHOTS = os.environ.get('SHOT_DIR', '/tmp/e2e')

BANK = json.load(open(os.path.join(os.path.dirname(__file__), '..', '..', 'server', 'question-banks', 'agentix_ai_bank.json')))['questions']
BANK_BY_PROMPT = {q['prompt']: q for q in BANK}
QUESTIONS_LEGACY = [
    {'id': 'q1', 'prompt': 'What is 2 + 2?', 'options': ['3', '4', '5', '6'], 'correctOptionIndex': 1, 'points': 1, 'difficulty': 'easy'},
    {'id': 'q2', 'prompt': 'Capital of France?', 'options': ['Berlin', 'Paris', 'Rome'], 'correctOptionIndex': 1, 'points': 1, 'difficulty': 'medium'},
    {'id': 'q3', 'prompt': 'Largest planet?', 'options': ['Earth', 'Mars', 'Jupiter', 'Venus'], 'correctOptionIndex': 2, 'points': 1, 'difficulty': 'hard'},
]

class Api:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
    def call(self, method, path, body=None):
        req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'Content-Type': 'application/json', 'X-Requested-With': 'AgentixQuiz'})
        try:
            with self.op.open(req) as r: return r.status, json.loads(r.read() or b'null')
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b'null')

def seed():
    a = Api()
    assert a.call('POST', '/api/auth/admin/login', {'password': ADMIN_PASSCODE})[0] == 200
    suffix = str(int(time.time()))[-6:]
    sid = f'BR-{suffix}'
    st, _ = a.call('POST', '/api/admin/students', {'specialId': sid, 'name': 'Browser Tester', 'receiptNumber': f'RC-{suffix}', 'branch': 'CSE', 'year': '3', 'classroom': 'A'})
    assert st == 201, st
    bank = f'browser_{suffix}.json'
    iso = lambda ms: time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(time.time() + ms / 1000))
    st, q = a.call('POST', '/api/admin/quizzes', {
        'title': f'Browser Quiz {suffix}', 'subject': 'General', 'durationMinutes': 45, 'questionBankFile': bank, 'questions': BANK,
        'config': {'retrieval': {'mode': 'difficulty_balanced', 'selectedFiles': [bank], 'questionCount': 30,
                                 'difficultyCounts': {'basic': 10, 'intermediate': 10, 'hard': 5, 'very_hard': 5}},
                   'marking': {'mode': 'difficulty', 'byDifficulty': {'basic': {'positive': 1, 'negative': 0}, 'intermediate': {'positive': 2, 'negative': 0},
                                                                     'hard': {'positive': 3, 'negative': 0}, 'very_hard': {'positive': 4, 'negative': 0}}},
                   'schedule': {'startAtUtc': iso(-60000), 'globalDeadlineUtc': iso(3600000)},
                   'features': {'mandatoryFullscreen': False, 'displayMarksAfterSubmit': True}}})
    assert st == 201, q
    qid = q['quiz']['id']
    st, r = a.call('POST', f'/api/admin/quizzes/{qid}/start'); assert st == 200, r
    return sid, f'RC-{suffix}', q['quiz']['title'], a

def main():
    sid, receipt, title, admin_api = seed()
    failures, csp, page_errors, bad_requests = [], [], [], []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={'width': 1366, 'height': 900})
        ctx.add_init_script("document.addEventListener('securitypolicyviolation',e=>{(window.__csp=window.__csp||[]).push(e.violatedDirective+' <- '+e.blockedURI)})")
        page = ctx.new_page()
        page.on('pageerror', lambda e: page_errors.append(str(e)))
        def on_resp(r):
            u = r.url
            if u.startswith(BASE) and r.status >= 400 and not (u.endswith('/api/auth/me') and r.status == 401):
                bad_requests.append(f'{r.status} {u}')
        page.on('response', on_resp)
        def flush_csp():
            try: csp.extend(page.evaluate('window.__csp||[]')); page.evaluate('window.__csp=[]')
            except Exception: pass

        # ---------- participant flow ----------
        page.goto(BASE); page.wait_for_selector('input[placeholder*="Participant ID"]')
        page.fill('input[placeholder*="Participant ID"]', sid)
        page.fill('input[placeholder*="Receipt Number"]', receipt)
        page.get_by_role('button', name='Sign In').click()
        page.wait_for_selector(f'text={title}', timeout=10000); flush_csp()
        page.screenshot(path=f'{SHOTS}/1_portal.png')

        page.get_by_role('button', name='Start').first.click()
        page.wait_for_selector('#acknowledge-instructions'); page.check('#acknowledge-instructions')
        page.screenshot(path=f'{SHOTS}/2_instructions.png')
        page.get_by_role('button', name='Start Quiz').click()
        page.wait_for_selector('[role=radiogroup]', timeout=10000); flush_csp()

        answered = 0
        tiers_seen = {}
        for i in range(30):
            body = page.inner_text('body')
            prompt = next((p for p in BANK_BY_PROMPT if p in body), None)
            assert prompt, f'question {i+1}: prompt not found on screen'
            q = BANK_BY_PROMPT[prompt]
            tiers_seen[q['difficulty']] = tiers_seen.get(q['difficulty'], 0) + 1
            correct_text = q['options'][q['correctOptionIndex']]
            clicked = False
            for radio in page.locator('[role=radio]').all():
                label = radio.inner_text().strip().split('\n')[-1].strip()
                if label == correct_text:
                    radio.click(); clicked = True; break
            assert clicked, f'correct option not found for {q["id"]}'
            answered += 1
            page.wait_for_timeout(120)
            if i < 29: page.get_by_role('button', name='Next').click()
            page.wait_for_timeout(80)
        assert tiers_seen == {'basic': 10, 'intermediate': 10, 'hard': 5, 'very_hard': 5}, tiers_seen
        page.screenshot(path=f'{SHOTS}/3_quiz.png')
        page.get_by_role('button', name='Review & Submit').click()
        page.get_by_role('button', name='Submit Exam').last.click()
        page.wait_for_timeout(2000); flush_csp()
        page.screenshot(path=f'{SHOTS}/4_submitted.png')
        body = page.inner_text('body')
        assert 'submitted' in body.lower() or 'submission' in body.lower(), body[:300]
        print('participant flow: OK (answered', answered, 'questions)')

        # ---------- admin flow ----------
        admin = ctx.new_page(); admin.on('pageerror', lambda e: page_errors.append(str(e)))
        admin.on('response', on_resp)
        admin.goto(BASE + '/admin'); admin.wait_for_selector('input[type=password]')
        admin.fill('input[type=password]', ADMIN_PASSCODE)
        admin.locator('button[type=submit]').first.click()
        admin.wait_for_timeout(2500)
        for label in ['Submissions', 'Participants', 'Quizzes', 'Audit']:
            loc = admin.get_by_role('button', name=label)
            if loc.count():
                loc.first.click(); admin.wait_for_timeout(700)
                admin.screenshot(path=f'{SHOTS}/admin_{label.lower()}.png')
        # --- Leaderboard: podium, difficulty breakdown, results export ---
        admin.get_by_role('button', name='Leaderboard').first.click()
        admin.wait_for_selector('[data-testid=podium-1]', timeout=10000)
        podium = admin.inner_text('[data-testid=podium-1]')
        assert 'Winner' in podium and '65' in podium, podium
        assert 'B 10/10' in podium and 'V 5/5' in podium, podium
        assert 'By difficulty' in admin.inner_text('body')
        admin.screenshot(path=f'{SHOTS}/admin_leaderboard.png')
        with admin.expect_download() as dl:
            admin.locator('[data-testid=export-results]').click()
        csv_text = open(dl.value.path(), encoding='utf-8').read()
        assert '"Rank","Title","Participant ID"' in csv_text and '"Winner"' in csv_text and sid in csv_text and '"10/10"' in csv_text, csv_text[:400]

        # --- Quiz editor: one-click championship format ---
        admin.get_by_role('button', name='Quizzes').first.click(); admin.wait_for_timeout(600)
        admin.get_by_role('button', name='Create Quiz Channel').first.click()
        admin.wait_for_selector('[data-testid=apply-championship-format]', timeout=8000)
        admin.locator('[data-testid=apply-championship-format]').click(); admin.wait_for_timeout(500)
        editor_values = admin.evaluate("Array.from(document.querySelectorAll('input[type=number]')).map(i => i.value)")
        for expected in ('10', '5', '30'):
            assert expected in editor_values, (expected, editor_values)
        admin.screenshot(path=f'{SHOTS}/admin_editor_preset.png')
        admin.keyboard.press('Escape')
        admin.goto(BASE + '/admin'); admin.wait_for_timeout(1500)

        # --- Submissions tab is server-driven: search + paging footer ---
        admin.get_by_role('button', name='Submissions').first.click(); admin.wait_for_timeout(800)
        admin.fill('input[type=search]', sid); admin.wait_for_timeout(1200)
        footer = admin.inner_text('body')
        assert 'Showing 1–1 of 1' in footer, footer[-400:]
        admin.fill('input[type=search]', 'zzz-no-such-person'); admin.wait_for_timeout(1200)
        assert 'No submissions match' in admin.inner_text('body')
        admin.fill('input[type=search]', '')
        admin.screenshot(path=f'{SHOTS}/admin_submissions_search.png')

        # --- Trash: delete a participant, then restore it through the UI ---
        st, roster = admin_api.call('GET', '/api/admin/students')
        pid = next(x['id'] for x in roster['students'] if x['specialId'] == sid)
        st, d = admin_api.call('DELETE', f'/api/admin/students/{pid}'); assert st == 200 and d.get('trashId'), d
        admin.get_by_role('button', name='Trash').first.click(); admin.wait_for_selector(f'text={sid}', timeout=8000)
        admin.screenshot(path=f'{SHOTS}/admin_trash.png')
        admin.get_by_role('button', name='Restore').first.click()
        admin.wait_for_selector('text=Restored participant', timeout=8000)
        admin.get_by_role('button', name='Participants').first.click(); admin.wait_for_selector(f'text={sid}', timeout=8000)
        admin.get_by_role('button', name='Submissions').first.click(); admin.fill('input[type=search]', sid); admin.wait_for_timeout(1200)
        assert 'Showing 1–1 of 1' in admin.inner_text('body'), 'restored participant lost their attempt'
        print('submissions paging/search + trash restore via UI: OK')

        admin_text = admin.inner_text('body')
        assert sid in admin_text or 'Browser Tester' in admin_text or 'Browser Quiz' in admin_text, admin_text[:400]
        try: csp.extend(admin.evaluate('window.__csp||[]'))
        except Exception: pass
        print('admin flow: OK')
        browser.close()

    if csp: failures.append(f'CSP violations: {sorted(set(csp))}')
    if page_errors: failures.append(f'uncaught page errors: {page_errors}')
    if bad_requests: failures.append(f'failed same-origin requests: {bad_requests}')
    if failures:
        print('FAIL\n' + '\n'.join(failures)); sys.exit(1)
    print('PASS: no CSP violations, no page errors, no failed requests')

if __name__ == '__main__': main()
