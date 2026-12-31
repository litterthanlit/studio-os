/** Set in a tab once the opening logo has played there. */
export const INTRO_KEY = "studio-os:preloader-shown";

/** Runs in the page's head. The logo is part of every page the server sends, so without this it covers each new page
 *  until React has started, even in a tab where it already played. */
export const introScript = `(function(){try{if(!sessionStorage.getItem(${JSON.stringify(INTRO_KEY)}))return}catch(e){}document.documentElement.setAttribute("data-intro","seen")})();`;
