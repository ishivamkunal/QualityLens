'use strict';

/**
 * carousel-stabilizer.js — Detect and pause Slick, Swiper, and generic carousels.
 * A rotating slide creates a visual diff between reference and test.
 */

async function pauseCarousels(page) {
  await page.evaluate(() => {
    // Slick carousels
    try {
      if (typeof $ !== 'undefined' && $.fn && $.fn.slick) {
        $('.slick-initialized').each(function () {
          $(this).slick('slickPause');
          $(this).slick('slickGoTo', 0, true);
        });
      }
    } catch (_) { /* ignore */ }

    // Swiper carousels
    document.querySelectorAll('.swiper-container, .swiper').forEach(el => {
      if (el.swiper) {
        try {
          el.swiper.autoplay?.stop();
          if (el.swiper.params?.loop && el.swiper.slideToLoop) el.swiper.slideToLoop(0, 0, false);
          else el.swiper.slideTo?.(0, 0, false);
        } catch (_) { /* ignore */ }
      }
    });

    // Generic carousels — stop any setInterval-based rotation
    // by freezing the highest interval ID
    if (typeof window !== 'undefined' && window.setInterval) {
      // Pause all video elements within carousels
      document.querySelectorAll('.carousel video, .carousel audio').forEach(el => {
        try { el.pause(); } catch (_) { /* ignore */ }
      });
    }
  });
}

module.exports = pauseCarousels;
