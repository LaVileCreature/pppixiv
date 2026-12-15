// Pixiv has replaced the names of its test flags with the start of their SHA-1.  Accept both.
const followFlags = ["recaptcha_follow_user", "7f18dc2"];

// Return true if this user needs a recaptcha token to follow other users.
export function requiredForFollows(pixivTests)
{
    return followFlags.some((flag) => pixivTests?.[flag]);
}

let loadPromise = null;
export function load()
{
    loadPromise ??= loadInner().catch((e) => {
        // Try again the next time we're called.
        console.error("Couldn't load recaptcha:", e);
        loadPromise = null;
    });
    return loadPromise;
}

async function loadInner()
{
    // Pixiv only uses recaptcha for some users.  Only load recaptcha if it's
    // actually needed.
    if(!requiredForFollows(ppixiv.pixivInfo?.pixivTests))
        return;

    if(!ppixiv.pixivInfo?.recaptchaKey)
    {
        console.warn("Pixiv requires recaptcha for this user, but we didn't get a recaptcha key");
        return;
    }

    // Note that Pixiv may have already loaded recaptcha before we were able to stop the site
    // scripts from running.  In principle we should be able to use the instance it created, but
    // for some reason it fails and requests time out at least in Firefox.  Loading it a second
    // time seems harmless and seems to avoid this problem.
    console.log("Loading recaptcha");

    let script = document.realCreateElement("script");
    script.src = `https://www.recaptcha.net/recaptcha/enterprise.js?render=${ppixiv.pixivInfo.recaptchaKey}`;
    document.head.appendChild(script);

    // Wait for it to load.
    await new Promise((accept, reject) => {
        script.addEventListener("load", accept, { once: true });
        script.addEventListener("error", () => reject(new Error("Recaptcha script didn't load")), { once: true });
    });
    script.remove();

    // Wait for recaptcha to be ready.
    console.log("Waiting for recaptcha");
    await waitForRecaptchaReady();
    console.log("Recaptcha is ready");

    // Send www/pageload on load like Pixiv does.  Don't call getRecaptchaToken here, since
    // it'll deadlock waiting for us to complete.  We don't need to wait for this to complete.
    window.grecaptcha.enterprise.execute(ppixiv.pixivInfo.recaptchaKey, { action: "www/pageload" });
}

function waitForRecaptchaReady()
{
    return new Promise((resolve) => {
        window.grecaptcha.enterprise.ready(() => resolve());
    });
}

// Return a token for action, or null if we can't get one.
export async function getRecaptchaToken(action)
{
    // Make sure Recaptcha has finished loading.
    await load();

    if(!ppixiv.pixivInfo?.recaptchaKey || !window.grecaptcha?.enterprise)
        return null;

    try {
        return await window.grecaptcha.enterprise.execute(ppixiv.pixivInfo.recaptchaKey, {action});
    } catch(e) {
        console.error("Couldn't get a recaptcha token:", e);
        return null;
    }
}
