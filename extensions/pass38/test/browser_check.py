"""Isolated desktop/mobile DOM smoke checks without network/browser localhost access.
Host-route and permission behavior are tested separately by node --test.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
with sync_playwright() as p:
  browser=p.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox','--disable-gpu','--enable-unsafe-swiftshader'])
  for label,w,h in [('desktop',1440,940),('mobile',390,844)]:
    page=browser.new_page(viewport={'width':w,'height':h},device_scale_factor=1)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_content((ROOT/'public/index.html').read_text(),wait_until='domcontentloaded')
    page.locator('.server-card').first.wait_for()
    assert page.locator('.server-card').count()==7
    page.locator('#query').fill('Memory')
    assert page.locator('.server-card').count()==1
    page.locator('#query').fill('')
    nav=f'.{"mobile-nav" if label=="mobile" else "nav"}'
    page.locator(f'{nav} button[data-page="connections"]').first.click()
    assert page.get_by_text('No MCP endpoints are configured',exact=False).count()==1
    page.locator(f'{nav} button[data-page="jobs"]').first.click()
    assert page.locator('#planJson').is_visible()
    assert page.locator('#submitJob').is_visible()
    page.locator('#planJson').fill('{invalid json}')
    page.locator('#submitJob').click()
    assert 'Invalid plan' in page.locator('#taskNotice').inner_text()
    page.locator(f'{nav} button[data-page="setup"]').first.click()
    assert page.get_by_text('allowReadOnlyTools',exact=False).count()>=1
    page.locator(f'{nav} button[data-page="neural"]').first.click()
    assert page.locator('#neuralFrame').is_visible()
    page.locator(f'{nav} button[data-page="jobs"]').first.click()
    page.locator("#planJson").fill('{"title":"Inspect local MCP server","steps":[{"id":"check_1","serverId":"demo_local","toolName":"get_info","args":{}},{"id":"check_2","serverId":"demo_local","toolName":"get_info","args":{}}]}')
    page.locator('#taskNotice').evaluate("el => el.textContent = 'Ready to create a workflow when the local gateway is running.'")
    page.screenshot(path=str(ROOT/f'{label}-pass38.png'),full_page=(label=='desktop'))
    assert not errors,errors
    print(label,'DOM smoke checks passed; screenshot saved')
    page.close()
  browser.close()
