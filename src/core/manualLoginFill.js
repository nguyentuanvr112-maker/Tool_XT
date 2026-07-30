'use strict';

function buildCredentialFillScript({ username, password, server }) {
    const serialized = JSON.stringify({
        username: String(username || ''),
        password: String(password || ''),
        server: String(server || '1')
    });

    return `(() => {
        'use strict';

        const credentials = Object.freeze(${serialized});
        let attempts = 0;
        let timer = null;

        const isVisible = element => {
            if (!element || element.disabled || element.readOnly) return false;
            const style = window.getComputedStyle(element);
            return style.display !== 'none'
                && style.visibility !== 'hidden'
                && style.opacity !== '0'
                && element.getClientRects().length > 0;
        };

        const normalize = value => String(value || '')
            .normalize('NFD')
            .replace(/[\\u0300-\\u036f]/g, '')
            .toLowerCase();

        const metadata = element => normalize([
            element.name,
            element.id,
            element.placeholder,
            element.autocomplete,
            element.getAttribute('aria-label')
        ].filter(Boolean).join(' '));

        const setNativeValue = (element, value) => {
            const prototype = Object.getPrototypeOf(element);
            const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
            if (descriptor && typeof descriptor.set === 'function') {
                descriptor.set.call(element, value);
            } else {
                element.value = value;
            }
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
        };

        const findUsernameField = inputs => {
            const editable = inputs.filter(element => {
                const type = normalize(element.type || 'text');
                return isVisible(element)
                    && ['text', 'email', 'tel'].includes(type)
                    && !/(captcha|turnstile|search|otp|code)/.test(metadata(element));
            });
            return editable.find(element => normalize(element.name) === 'user')
                || editable.find(element => {
                return /(so dien thoai|dien thoai|email|user|username|account|tai khoan|phone|login)/.test(metadata(element));
            }) || editable[0] || null;
        };

        const selectServer = () => {
            const target = normalize(credentials.server);
            const selects = Array.from(document.querySelectorAll('select')).filter(isVisible);
            const select = selects.find(element => normalize(element.name) === 'server')
                || selects.find(element => /(server|may chu|vu tru)/.test(metadata(element)));
            if (!select) return false;
            const option = Array.from(select.options).find(item => {
                const value = normalize(item.value);
                const text = normalize(item.textContent);
                return value === target
                    || text === target
                    || text.includes('vu tru ' + target)
                    || text.includes('server ' + target);
            });
            if (!option) return false;
            setNativeValue(select, option.value);
            return true;
        };

        const fill = () => {
            attempts += 1;
            const inputs = Array.from(document.querySelectorAll('input'));
            const usernameField = findUsernameField(inputs);
            const passwordField = inputs.find(element => {
                return normalize(element.name) === 'pass'
                    && normalize(element.type) === 'password'
                    && isVisible(element);
            }) || inputs.find(element => normalize(element.type) === 'password' && isVisible(element)) || null;

            if (usernameField && usernameField.value !== credentials.username) {
                setNativeValue(usernameField, credentials.username);
            }
            if (passwordField && credentials.password && passwordField.value !== credentials.password) {
                setNativeValue(passwordField, credentials.password);
            }
            const serverFilled = selectServer();
            const complete = Boolean(usernameField)
                && (!credentials.password || Boolean(passwordField));

            if ((complete || attempts >= 80) && timer !== null) {
                window.clearInterval(timer);
                timer = null;
            }
            return {
                complete,
                usernameFilled: Boolean(usernameField),
                passwordFilled: Boolean(passwordField && credentials.password),
                serverFilled
            };
        };

        const initial = fill();
        if (!initial.complete) {
            timer = window.setInterval(fill, 250);
        }
        return { scheduled: true, ...initial };
    })()`;
}

module.exports = { buildCredentialFillScript };
