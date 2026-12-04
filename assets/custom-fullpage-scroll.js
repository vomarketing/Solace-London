/**
 * Hybrid Fullpage Scroll Controller using Swiper
 */

if (!window.FullpageScrollController) {
  class FullpageScrollController {
    static config = {
      footerBreakpoint: 768,
      mobileBreakpoint: 900,
      animationDuration: 650,
      desktopWheelThreshold: 55,
      mobileSwipeThreshold: 40,
      footerRevealCooldown: 750,
      footerToggleCooldown: 300,
      footerWheelMinDelta: 15,
      wheelGestureGap: 150,
      wheelGestureDeltaJump: 4
    };

    static selectors = {
      mainContent: '#MainContent',
      childSections: ':scope > .shopify-section, :scope > div:not(.swiper-wrapper)',
      headerContrastElements: '[data-header-mode]',
      header: '.js-header',
      pdpMain: '.pdp-new__main',
      pdpNew: '.js-pdp-new',
      pdpGallery: '.js-pdp-gallery-column',
      pdpContent: '.js-pdp-content-column',
      footerSection: '.shopify-section--footer, .js-section-footer',
      footer: '.js-section-footer',
      videos: 'video',
      ignoreScrollElements: '.drawer, .js-pdp-zoom-modal, .drw-Drawers, .js-cart-drawer, .ft-NewsletterPopup, .pb-PromoBar'
    };

    static classes = {
      swiper: 'swiper',
      fullpageSwiper: 'fullpage-swiper',
      editorialSwiper: 'pdp-editorial-swiper',
      swiperWrapper: 'swiper-wrapper',
      fullpageWrapper: 'fullpage-wrapper',
      swiperSlide: 'swiper-slide',
      fullpageSlide: 'fullpage-slide',
      shopifySection: 'shopify-section',
      editorialActive: 'is-editorial-active',
      pdpTransitioning: 'is-pdp-transitioning',
      pdpPinned: 'is-pdp-pinned',
      isLastSlide: 'is-last-slide',
      footerRevealed: 'is-footer-revealed'
    };

    static events = {
      toEditorial: 'pdp:transition:to-editorial',
      fromEditorial: 'pdp:transition:from-editorial',
      sheetBottomOverscroll: 'pdp:sheet:bottom-overscroll',
      slideChange: 'fullpage:slideChange',
      footerChange: 'fullpage:footerChange',
      ready: 'fullpage:ready',
      prevSlide: 'fullpage:prevSlide',
      nextSlide: 'fullpage:nextSlide',
      lock: 'fullpage:lock',
      unlock: 'fullpage:unlock'
    };

    static states = {
      PDP_IDLE: 'pdp:idle',
      TO_EDITORIAL: 'transition:to-editorial',
      EDITORIAL_IDLE: 'editorial:idle',
      TO_PDP: 'transition:to-pdp'
    };

    static awaitSwiper() {
      return new Promise((resolve) => {
        if (window.Swiper) {
          resolve();
          return;
        }
        let retries = 0;
        const maxRetries = 100;
        const check = setInterval(() => {
          if (window.Swiper) {
            clearInterval(check);
            resolve();
          } else if (retries >= maxRetries) {
            clearInterval(check);
            console.warn('Swiper load timeout');
            resolve();
          }
          retries++;
        }, 50);
      });
    }

    constructor() {
      this.config = FullpageScrollController.config;
      this.selectors = FullpageScrollController.selectors;
      this.classes = FullpageScrollController.classes;
      this.events = FullpageScrollController.events;
      this.swiper = null;
      this.container = document.querySelector(this.selectors.mainContent);
      this.wrapper = null;
      this.slides = [];
      this.pdpSection = null;
      this.editorialContainer = null;
      this.isProductPage = false;
      this.abortController = new AbortController();
      this.footerBreakpoint = this.config.footerBreakpoint;
      this.state = FullpageScrollController.states.PDP_IDLE;
      this.wheelDeltaAccumulator = 0;
      this.wheelTimeout = null;
      this.isFooterRevealed = false;
      this.lastFooterToggleTime = 0;
      this.lastWheel = null;
      this.lastFooterActionDirection = 1;
      this.isSwiperInputLocked = false;
      this.isChildLocked = false;
      this.footerUnlockTimer = null;

      if (this.canActivate()) {
        this.init();
      }
    }

    canActivate() {
      return document.body.hasAttribute('data-fullpage-scroll') && !!this.container;
    }

    init() {
      FullpageScrollController.awaitSwiper().then(() => {
        if (window.Swiper) {
          this.setup();
        }
      });
    }

    setup(preserveState = true) {
      let savedState = null;
      if (preserveState && this.swiper) {
        savedState = {
          activeIndex: this.swiper.activeIndex || 0,
          isEditorialActive: document.body.classList.contains(this.classes.editorialActive),
          isPinned: document.body.classList.contains(this.classes.pdpPinned),
          state: this.state
        };
      }

      this.destroy();
      this.isProductPage = document.body.classList.contains('template-product') || !!document.querySelector(this.selectors.pdpMain);

      if (this.isProductPage) {
        const isMobile = window.innerWidth <= this.config.mobileBreakpoint;
        const pdpScroll = document.body.getAttribute('data-pdp-scroll');
        if (isMobile && pdpScroll === 'normal') {
          this.dispatchReadyEvent(null);
          return;
        }
        this.setupProductHybrid(savedState);
      } else {
        this.setupIndexFullpage(savedState);
      }

      this.bindNavigationEvents();
      this.bindFooterRevealEvents();
      this.bindThemeEditorEvents();
    }

    bindNavigationEvents() {
      const { signal } = this.abortController;

      document.addEventListener(this.events.prevSlide, () => {
        if (this.isFooterRevealed) {
          this.setFooterRevealed(false);
          return;
        }
        if (this.swiper) {
          this.swiper.slidePrev();
        }
      }, { signal });

      document.addEventListener(this.events.nextSlide, () => {
        if (this.swiper) {
          this.swiper.slideNext();
        }
      }, { signal });

      document.addEventListener(this.events.lock, () => {
        this.isChildLocked = true;
        if (this.swiper) {
          this.swiper.allowTouchMove = false;
          if (this.swiper.mousewheel && typeof this.swiper.mousewheel.disable === 'function') {
            this.swiper.mousewheel.disable();
          }
        }
      }, { signal });

      document.addEventListener(this.events.unlock, () => {
        this.isChildLocked = false;
        if (this.swiper && !this.isSwiperInputLocked) {
          this.swiper.allowTouchMove = true;
          if (this.swiper.mousewheel && typeof this.swiper.mousewheel.enable === 'function') {
            this.swiper.mousewheel.enable();
          }
        }
      }, { signal });

      const footerMediaQuery = window.matchMedia(`(min-width: ${this.footerBreakpoint}px)`);
      const mobileMediaQuery = window.matchMedia(`(min-width: ${this.config.mobileBreakpoint + 1}px)`);
      const handleBreakpoint = () => {
        this.setup(true);
      };
      footerMediaQuery.addEventListener('change', handleBreakpoint, { signal });
      mobileMediaQuery.addEventListener('change', handleBreakpoint, { signal });
    }

    /**
     * An empty section wrapper is hidden by CSS, and Swiper drops a hidden slide
     * from its position grid but not from its slide list, so the last slide
     * becomes unreachable. The footer placeholder is empty by design.
     *
     * @param {Element} section
     * @returns {boolean}
     */
    rendersContent(section) {
      if (section.classList.contains('shopify-section--footer')) return true;
      return !section.matches(':empty');
    }

    setupIndexFullpage(savedState = null) {
      if (!this.container) return;

      let swiperContainer = this.container.querySelector(`:scope > .${this.classes.fullpageSwiper}`);
      if (!swiperContainer) {
        swiperContainer = document.createElement('div');
        swiperContainer.className = `${this.classes.swiper} ${this.classes.fullpageSwiper}`;

        const wrapper = document.createElement('div');
        wrapper.className = `${this.classes.swiperWrapper} ${this.classes.fullpageWrapper}`;

        const isFooterExcluded = window.innerWidth >= this.footerBreakpoint;

        const childSections = Array.from(this.container.querySelectorAll(this.selectors.childSections)).filter(
          (el) =>
            this.rendersContent(el) &&
            !el.classList.contains('js-section-footer') &&
            !(isFooterExcluded && el.classList.contains('shopify-section--footer'))
        );

        childSections.forEach((section) => {
          section.classList.add(this.classes.swiperSlide, this.classes.fullpageSlide);
          wrapper.appendChild(section);
        });

        swiperContainer.appendChild(wrapper);
        this.container.appendChild(swiperContainer);
      }
      this.wrapper = swiperContainer.querySelector(`.${this.classes.swiperWrapper}`);
      this.slides = Array.from(this.wrapper.children);
      this.updateLastSlide();

      if (this.slides.length <= 1) {
        this.dispatchReadyEvent(null);
        return;
      }

      const initialSlide = (savedState && typeof savedState.activeIndex === 'number')
        ? Math.min(Math.max(0, savedState.activeIndex), this.slides.length - 1)
        : 0;

      this.initSwiperInstance(swiperContainer, initialSlide);
    }

    setupProductHybrid(savedState = null) {
      const pdpMain = document.querySelector(this.selectors.pdpMain) || document.querySelector(this.selectors.pdpNew);
      if (!pdpMain) {
        this.setupIndexFullpage(savedState);
        return;
      }

      this.pdpSection = pdpMain.closest(`.${this.classes.shopifySection}`) || pdpMain.parentElement;

      const allSections = Array.from(this.container.querySelectorAll(`:scope > .${this.classes.shopifySection}`));
      const pdpIndex = allSections.indexOf(this.pdpSection);
      const editorialSections = pdpIndex !== -1 ? allSections.slice(pdpIndex + 1) : [];

      const isFooterExcluded = window.innerWidth >= this.footerBreakpoint;

      const targetSlides = editorialSections.filter(
        (el) =>
          this.rendersContent(el) &&
          !el.classList.contains('js-section-footer') &&
          !(isFooterExcluded && el.classList.contains('shopify-section--footer'))
      );

      if (!targetSlides.length) {
        this.dispatchReadyEvent(null);
        return;
      }

      let editorialContainer = this.container.querySelector(`.${this.classes.editorialSwiper}`);
      if (!editorialContainer) {
        editorialContainer = document.createElement('div');
        editorialContainer.className = `${this.classes.swiper} ${this.classes.fullpageSwiper} ${this.classes.editorialSwiper}`;

        const wrapper = document.createElement('div');
        wrapper.className = `${this.classes.swiperWrapper} ${this.classes.fullpageWrapper}`;

        targetSlides.forEach((section) => {
          section.classList.add(this.classes.swiperSlide, this.classes.fullpageSlide);
          wrapper.appendChild(section);
        });

        editorialContainer.appendChild(wrapper);
        this.container.appendChild(editorialContainer);
      }
      this.editorialContainer = editorialContainer;
      this.wrapper = editorialContainer.querySelector(`.${this.classes.swiperWrapper}`);
      this.slides = targetSlides;
      this.updateLastSlide();

      const initialSlide = (savedState && typeof savedState.activeIndex === 'number')
        ? Math.min(Math.max(0, savedState.activeIndex), this.slides.length - 1)
        : 0;

      this.initSwiperInstance(this.editorialContainer, initialSlide);
      this.bindHybridScrollEvents();

      if (savedState?.isEditorialActive) {
        document.body.classList.add(this.classes.pdpPinned, this.classes.editorialActive);
        if (this.pdpSection) {
          this.pdpSection.setAttribute('aria-hidden', 'true');
        }
        this.state = FullpageScrollController.states.EDITORIAL_IDLE;
        const activeSlide = this.swiper?.slides?.[initialSlide];
        if (activeSlide) {
          this.updateHeaderContrast(activeSlide);
          this.manageVideos(activeSlide);
        }
      }
    }

    initSwiperInstance(targetElement, initialSlide = 0) {
      if (!window.Swiper || !targetElement) return;

      if ('scrollRestoration' in history) {
        history.scrollRestoration = 'manual';
      }

      this.swiper = new window.Swiper(targetElement, {
        initialSlide: initialSlide || 0,
        direction: 'vertical',
        slidesPerView: 1,
        // Hero images below the first slide use loading="lazy" (LCP fix). This
        // container clips off-screen slides, so native lazy loading would not
        // start until a slide is already entering; let Swiper un-lazy the
        // adjacent slide instead.
        lazyPreloadPrevNext: 1,
        spaceBetween: 0,
        speed: 600,
        resizeObserver: this.isProductPage || document.documentElement.classList.contains('force-vh-fallback'),
        preventInteractionOnTransition: !this.isProductPage,
        effect: 'creative',
        creativeEffect: {
          prev: {
            shadow: false,
            translate: [0, 0, -1]
          },
          next: {
            translate: [0, '100%', 0]
          }
        },
        mousewheel: {
          releaseOnEdges: true,
          sensitivity: 0.8,
          thresholdDelta: 15,
          thresholdTime: 400,
          forceToAxis: true
        },
        touchReleaseOnEdges: true,
        resistanceRatio: 0.65,
        watchOverflow: true,
        nested: true,
        a11y: {
          enabled: true,
          prevSlideMessage: 'Previous section',
          nextSlideMessage: 'Next section',
          firstSlideMessage: 'This is the first section',
          lastSlideMessage: 'This is the last section',
          slideLabelMessage: 'Section {{index}} of {{slidesLength}}',
          itemRoleDescriptionMessage: 'section',
          containerRoleDescriptionMessage: 'fullpage scroll'
        },
        keyboard: {
          enabled: true,
          onlyInViewport: true,
          pageUpDown: true
        },
        followFinger: true,
        passiveListeners: true,
        on: {
          beforeResize: (sw) => {
            if (this.isProductPage) return;

            sw.setTransition(0);
            if (sw.animating) sw.transitionEnd();
          },
          init: (sw) => {
            this.updateLastSlide(sw);
            this.handleSlideChange(sw);
            const activeSlide = sw.slides[sw.activeIndex];
            if (activeSlide && (!this.isProductPage || document.body.classList.contains(this.classes.editorialActive))) {
              this.updateHeaderContrast(activeSlide);
            }
            this.notifySlideChange(sw);
          },
          slideChangeTransitionStart: (sw) => {
            window._swiperIsTransitioning = true;
            this.handleSlideChange(sw);
            const activeSlide = sw.slides[sw.activeIndex];
            if (activeSlide && !this.isProductPage) {
              this.updateHeaderContrast(activeSlide);
            }
            this.notifySlideChange(sw);
          },
          slideChangeTransitionEnd: (sw) => {
            window._swiperIsTransitioning = false;
            const activeSlide = sw.slides[sw.activeIndex];
            if (activeSlide) {
              this.updateHeaderContrast(activeSlide);
            }
          },
          transitionStart: () => {
            window._swiperIsTransitioning = true;
          },
          transitionEnd: () => {
            window._swiperIsTransitioning = false;
          }
        }
      });

      this.dispatchReadyEvent(this.swiper);
    }

    bindHybridScrollEvents() {
      if (!this.isProductPage || !this.pdpSection || !this.editorialContainer) return;
      const { signal } = this.abortController;

      const activateEditorial = () => {
        if (this.state === FullpageScrollController.states.TO_EDITORIAL || this.state === FullpageScrollController.states.EDITORIAL_IDLE) return;
        this.state = FullpageScrollController.states.TO_EDITORIAL;

        document.body.classList.add(this.classes.pdpPinned, this.classes.pdpTransitioning, this.classes.editorialActive);

        if (this.pdpSection) {
          this.pdpSection.setAttribute('aria-hidden', 'true');
        }

        if (this.swiper) {
          this.swiper.slideTo(0, 0);
          if (this.swiper.mousewheel && typeof this.swiper.mousewheel.disable === 'function') {
            this.swiper.mousewheel.disable();
          }
          const activeSlide = this.swiper.slides[0];
          if (activeSlide) {
            this.updateHeaderContrast(activeSlide);
            this.manageVideos(activeSlide);
          }
        }

        setTimeout(() => {
          document.body.classList.remove(this.classes.pdpTransitioning);
          if (this.swiper && this.swiper.mousewheel && typeof this.swiper.mousewheel.enable === 'function') {
            this.swiper.mousewheel.enable();
          }
          this.state = FullpageScrollController.states.EDITORIAL_IDLE;
        }, this.config.animationDuration);
      };

      const deactivateEditorial = () => {
        if (this.state === FullpageScrollController.states.TO_PDP || this.state === FullpageScrollController.states.PDP_IDLE) return;
        this.state = FullpageScrollController.states.TO_PDP;

        document.body.classList.add(this.classes.pdpTransitioning);
        document.body.classList.remove(this.classes.editorialActive);

        if (this.pdpSection) {
          this.pdpSection.removeAttribute('aria-hidden');
        }

        if (this.swiper && this.swiper.mousewheel && typeof this.swiper.mousewheel.disable === 'function') {
          this.swiper.mousewheel.disable();
        }

        if (window.headerContrastController && typeof window.headerContrastController.detectSectionMode === 'function') {
          window.headerContrastController.detectSectionMode();
        }

        document.dispatchEvent(new CustomEvent(this.events.fromEditorial));

        setTimeout(() => {
          document.body.classList.remove(this.classes.pdpTransitioning, this.classes.pdpPinned);
          if (this.swiper && this.swiper.mousewheel && typeof this.swiper.mousewheel.enable === 'function') {
            this.swiper.mousewheel.enable();
          }
          this.state = FullpageScrollController.states.PDP_IDLE;
        }, this.config.animationDuration);
      };

      // Listen for Mobile Events from main-product-new.js
      document.addEventListener(this.events.sheetBottomOverscroll, activateEditorial, { signal });
      document.addEventListener(this.events.toEditorial, activateEditorial, { signal });
      document.addEventListener(this.events.fromEditorial, deactivateEditorial, { signal });

      // Listen for Mobile Swipe Down on Editorial Container to return to PDP
      if (this.editorialContainer) {
        let edTouchStartY = 0;
        let edTouchStartX = 0;

        this.editorialContainer.addEventListener('touchstart', (e) => {
          if (e.touches && e.touches.length > 0) {
            edTouchStartY = e.touches[0].clientY;
            edTouchStartX = e.touches[0].clientX;
          }
        }, { passive: true, signal });

        this.editorialContainer.addEventListener('touchend', (e) => {
          if (!e.changedTouches || e.changedTouches.length === 0) return;
          const diffY = edTouchStartY - e.changedTouches[0].clientY; // > 0 is swipe up, < 0 is swipe down
          const diffX = Math.abs(edTouchStartX - e.changedTouches[0].clientX);

          const isMobile = window.matchMedia(`(max-width: ${this.config.mobileBreakpoint}px)`).matches;
          if (isMobile && this.state === FullpageScrollController.states.EDITORIAL_IDLE) {
            // User swipes DOWN to go UP to PDP (return back)
            if (this.swiper && this.swiper.activeIndex === 0 && diffY < -this.config.mobileSwipeThreshold && diffX < Math.abs(diffY) * 0.8) {
              deactivateEditorial();
            }
          }
        }, { passive: true, signal });
      }

      const handleWheel = (e) => {
        // Prevent action if scrolling inside modals/drawers
        if (e.target.closest(this.selectors.ignoreScrollElements)) {
          return;
        }

        const isMobile = window.matchMedia(`(max-width: ${this.config.mobileBreakpoint}px)`).matches;

        if (this.state === FullpageScrollController.states.TO_EDITORIAL || this.state === FullpageScrollController.states.TO_PDP) {
          if (e.cancelable && !isMobile) e.preventDefault();
          return;
        }

        if (this.state === FullpageScrollController.states.EDITORIAL_IDLE) {
          if (isMobile) return;

          // Absorb momentum to prevent skipping the first slide and exiting prematurely
          if (this.swiper && this.swiper.activeIndex === 0 && e.deltaY < 0 && !this.isFooterRevealed) {
            const timeSinceSlideChange = Date.now() - Math.max(this.lastSlideChangeTime || 0, this.lastFooterToggleTime);

            // Block exit for 800ms after arriving at slide 0 to absorb Mac trackpad momentum
            if (timeSinceSlideChange > 800) {
              this.wheelDeltaAccumulatorUp = (this.wheelDeltaAccumulatorUp || 0) + e.deltaY;

              if (this.wheelDeltaAccumulatorUp < -this.config.desktopWheelThreshold) {
                if (e.cancelable) e.preventDefault();
                deactivateEditorial();
                this.wheelDeltaAccumulatorUp = 0;
              }
            } else {
              // Still cooling down from previous slide change, absorb momentum
              if (e.cancelable) e.preventDefault();
              this.wheelDeltaAccumulatorUp = 0;
            }
          } else {
            this.wheelDeltaAccumulatorUp = 0;
          }
          return;
        }

        // We only care about desktop wheel logic in this file
        if (isMobile) return;

        const maxScroll = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
        const isAtPageBottom = (window.innerHeight + window.scrollY) >= (maxScroll - 40);
        const contentCol = document.querySelector(this.selectors.pdpContent);
        const isTargetingContent = !!(e.target && e.target.closest && e.target.closest(this.selectors.pdpContent));
        const isContentAtBottom = contentCol ? (contentCol.scrollTop + contentCol.clientHeight >= contentCol.scrollHeight - 20) : true;
        const canTriggerEditorial = isTargetingContent ? (isAtPageBottom && isContentAtBottom) : isAtPageBottom;

        if (canTriggerEditorial) {
          if (e.deltaY > 0) {
            this.wheelDeltaAccumulator += e.deltaY;
            if (this.wheelDeltaAccumulator > this.config.desktopWheelThreshold) {
              if (e.cancelable) e.preventDefault();
              activateEditorial();
              this.wheelDeltaAccumulator = 0;
            }
          } else {
            this.wheelDeltaAccumulator = 0;
          }

          if (this.wheelTimeout) clearTimeout(this.wheelTimeout);
          this.wheelTimeout = setTimeout(() => {
            this.wheelDeltaAccumulator = 0;
          }, 500);
        } else {
          this.wheelDeltaAccumulator = 0;
        }
      };

      window.addEventListener('wheel', handleWheel, { passive: false, signal });
    }

    /**
     * From the footer breakpoint up the footer is a step of its own after the last
     * slide: the slide first lands full screen, the next scroll down pushes it up
     * by the footer height, and scrolling up hides the footer before leaving it.
     */
    bindFooterRevealEvents() {
      const { signal } = this.abortController;

      // Capture phase so this runs before Swiper's own wheel listener on the container.
      window.addEventListener('wheel', (e) => {
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        if (e.target.closest?.(this.selectors.ignoreScrollElements)) return;

        const now = Date.now();
        const delta = Math.abs(e.deltaY);
        const direction = Math.sign(e.deltaY);
        const prev = this.lastWheel;
        this.lastWheel = { time: now, delta, direction };

        // Same heuristic as Swiper's mousewheel module: trackpad momentum arrives
        // as a stream of shrinking deltas, while a new swipe reverses direction,
        // speeds up, or follows a pause.
        const isNewGesture = !prev
          || direction !== prev.direction
          || delta > prev.delta + this.config.wheelGestureDeltaJump
          || now - prev.time > this.config.wheelGestureGap;

        if (
          isNewGesture
          && this.isSwiperInputLocked
          && !this.isFooterRevealed
          && now - this.lastFooterToggleTime > this.config.wheelGestureGap
        ) {
          this.setSwiperInputEnabled(true);
        }

        if (this.isFooterRevealed || this.isSwiperInputLocked) e.stopPropagation();

        const toggleDirection = this.isFooterRevealed ? -1 : 1;
        if (direction !== toggleDirection || delta < this.config.footerWheelMinDelta) return;
        if (!this.canToggleFooter()) return;

        // Momentum always follows the last move, so scrolling against it is a
        // deliberate swipe even mid-stream; scrolling with it must be a new gesture.
        const isReversal = direction !== this.lastFooterActionDirection;
        if (isNewGesture || isReversal) {
          this.setFooterRevealed(!this.isFooterRevealed);
          e.stopPropagation();
        }
      }, { passive: true, capture: true, signal });

      let touchStartY = 0;
      let touchStartX = 0;

      window.addEventListener('touchstart', (e) => {
        const touch = e.touches?.[0];
        if (!touch) return;
        touchStartY = touch.clientY;
        touchStartX = touch.clientX;
      }, { passive: true, signal });

      window.addEventListener('touchend', (e) => {
        const touch = e.changedTouches?.[0];
        if (!touch || !this.canToggleFooter()) return;
        if (e.target.closest?.(this.selectors.ignoreScrollElements)) return;

        const diffY = touchStartY - touch.clientY;
        const diffX = Math.abs(touchStartX - touch.clientX);
        if (Math.abs(diffY) < this.config.mobileSwipeThreshold || diffX > Math.abs(diffY)) return;

        if (this.isFooterRevealed ? diffY < 0 : diffY > 0) {
          this.setFooterRevealed(!this.isFooterRevealed);
        }
      }, { passive: true, signal });

      document.addEventListener('keydown', (e) => {
        if (!this.canToggleFooter()) return;
        if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;

        const keys = this.isFooterRevealed ? ['ArrowUp', 'PageUp'] : ['ArrowDown', 'PageDown'];
        if (keys.includes(e.key)) {
          this.setFooterRevealed(!this.isFooterRevealed);
        }
      }, { signal });
    }

    hasFooterStep() {
      return window.innerWidth >= this.footerBreakpoint && !!document.querySelector(this.selectors.footer);
    }

    isOnLastSlide(swiperInstance = this.swiper) {
      const total = swiperInstance?.slides?.length || 0;
      if (!total) return false;
      if (this.isProductPage && !document.body.classList.contains(this.classes.editorialActive)) return false;
      return swiperInstance.activeIndex === total - 1;
    }

    /**
     * Below the footer breakpoint the footer is the last slide itself.
     *
     * @param {object} [swiperInstance]
     * @returns {boolean}
     */
    isFooterVisible(swiperInstance = this.swiper) {
      if (window.innerWidth >= this.footerBreakpoint) return this.isFooterRevealed;
      return this.isOnLastSlide(swiperInstance);
    }

    canToggleFooter() {
      if (this.isChildLocked || !this.hasFooterStep() || !this.isOnLastSlide()) return false;
      if (document.body.classList.contains('is-newsletter-popup-open')) return false;
      const now = Date.now();
      return now - (this.lastSlideChangeTime || 0) > this.config.footerRevealCooldown
        && now - this.lastFooterToggleTime > this.config.footerToggleCooldown;
    }

    setFooterRevealed(isRevealed) {
      if (this.isFooterRevealed === isRevealed) return;
      this.isFooterRevealed = isRevealed;
      this.lastFooterToggleTime = Date.now();
      this.lastFooterActionDirection = isRevealed ? 1 : -1;
      document.body.classList.toggle(this.classes.footerRevealed, isRevealed);

      clearTimeout(this.footerUnlockTimer);
      if (isRevealed) {
        this.setSwiperInputEnabled(false);
      } else {
        this.scheduleSwiperInputUnlock();
      }

      document.dispatchEvent(new CustomEvent(this.events.footerChange, {
        detail: { isVisible: this.isFooterVisible() }
      }));
    }

    setSwiperInputEnabled(isEnabled) {
      clearTimeout(this.footerUnlockTimer);
      this.isSwiperInputLocked = !isEnabled;
      if (!this.swiper || (isEnabled && this.isChildLocked)) return;
      const method = isEnabled ? 'enable' : 'disable';
      this.swiper.allowTouchMove = isEnabled;
      if (typeof this.swiper.mousewheel?.[method] === 'function') this.swiper.mousewheel[method]();
      if (typeof this.swiper.keyboard?.[method] === 'function') this.swiper.keyboard[method]();
    }

    /**
     * Momentum from the gesture that hid the footer must not reach Swiper, or it
     * would carry straight on to the previous slide. The wheel listener unlocks
     * early as soon as a new gesture starts; this covers the momentum running out.
     */
    scheduleSwiperInputUnlock() {
      this.footerUnlockTimer = setTimeout(() => {
        if (this.isFooterRevealed) return;
        const sinceLastWheel = Date.now() - (this.lastWheel?.time || 0);
        if (sinceLastWheel < this.config.wheelGestureGap) {
          this.scheduleSwiperInputUnlock();
          return;
        }
        this.setSwiperInputEnabled(true);
      }, this.config.wheelGestureGap);
    }

    updateLastSlide(swiperInstance) {
      const slides = swiperInstance?.slides ? Array.from(swiperInstance.slides) : (this.slides ? Array.from(this.slides) : []);
      if (!slides.length) return;

      const lastIndex = slides.length - 1;
      slides.forEach((slide, index) => {
        const isLast = index === lastIndex;
        slide.classList.toggle(this.classes.isLastSlide, isLast);
      });
    }

    handleSlideChange(swiperInstance) {
      this.lastSlideChangeTime = Date.now();
      this.lastFooterActionDirection = swiperInstance.activeIndex < (swiperInstance.previousIndex ?? 0) ? -1 : 1;
      if (this.isFooterRevealed && !this.isOnLastSlide(swiperInstance)) {
        this.setFooterRevealed(false);
      }
      const activeSlide = swiperInstance.slides[swiperInstance.activeIndex];
      if (!activeSlide) return;

      this.manageVideos(activeSlide);
    }

    notifySlideChange(swiperInstance) {
      const total = swiperInstance.slides ? swiperInstance.slides.length : 0;
      let isLastSlide = total > 0 && swiperInstance.activeIndex === total - 1;
      if (this.isProductPage && !document.body.classList.contains(this.classes.editorialActive)) {
        isLastSlide = false;
      }
      document.dispatchEvent(new CustomEvent('fullpage:slideChange', {
        detail: {
          isLastSlide,
          isFooterVisible: this.isFooterVisible(swiperInstance),
          activeIndex: swiperInstance.activeIndex
        }
      }));
    }

    updateHeaderContrast(activeSlide) {
      let mode = activeSlide.getAttribute('data-header-mode');

      if (!mode) {
        const contrastChild = activeSlide.querySelector(this.selectors.headerContrastElements);
        if (contrastChild) {
          mode = contrastChild.getAttribute('data-header-mode');
        }
      }

      mode = mode || 'dark';

      if (window.headerContrastController && typeof window.headerContrastController.updateContrast === 'function') {
        window.headerContrastController.updateContrast(mode, false);
      } else if (window.SolaceHeaderContrast) {
        const header = document.querySelector(this.selectors.header);
        if (header) {
          header.setAttribute('data-header-mode', mode);
          header.setAttribute('data-header-split', 'false');
        }
      }
    }

    manageVideos(activeSlide) {
      if (this.wrapper) {
        const allVideos = this.wrapper.querySelectorAll(this.selectors.videos);
        allVideos.forEach((video) => {
          if (!activeSlide.contains(video)) {
            try {
              video.pause();
            } catch (e) {
              console.log('errors: ', e);
            }
          }
        });
      }

      const activeVideos = activeSlide.querySelectorAll(this.selectors.videos);
      activeVideos.forEach((video) => {
        try {
          if (video.paused && video.getAttribute('autoplay') !== null) {
            const playPromise = video.play();
            if (playPromise !== undefined) {
              playPromise.catch(() => {});
            }
          }
        } catch (e) {
          console.log('errors: ', e);
        }
      });
    }

    dispatchReadyEvent(swiperInstance) {
      this.isReady = true;
      document.dispatchEvent(new CustomEvent('fullpage:ready', {
        detail: { instance: this, swiper: swiperInstance }
      }));

      if (!this.isProductPage) {
        const activeSlide = swiperInstance?.slides?.[swiperInstance.activeIndex] || this.slides[0];
        if (activeSlide) {
          requestAnimationFrame(() => this.updateHeaderContrast(activeSlide));
        }
      }
    }

    bindThemeEditorEvents() {
      const { signal } = this.abortController;

      const refresh = () => {
        if (this.swiper) {
          this.setup();
        }
      };

      document.addEventListener('shopify:section:load', refresh, { signal });
      document.addEventListener('shopify:section:reorder', refresh, { signal });
      document.addEventListener('shopify:section:select', (e) => {
        refresh();
        const sectionId = e.detail?.sectionId;
        if (sectionId && this.swiper && this.slides) {
          const index = this.slides.findIndex((s) => s.id === `shopify-section-${sectionId}`);
          if (index !== -1) {
            this.swiper.slideTo(index);
          }
        }
      }, { signal });
    }

    resetDOMElements() {
      if (!this.container) return;
      const fullpageSwipers = this.container.querySelectorAll(`.${this.classes.fullpageSwiper}`);
      fullpageSwipers.forEach((swiperEl) => {
        const wrapper = swiperEl.querySelector(`.${this.classes.swiperWrapper}`);
        if (wrapper) {
          const slides = Array.from(wrapper.children);
          slides.forEach((slide) => {
            slide.classList.remove(this.classes.swiperSlide, this.classes.fullpageSlide);
            this.container.appendChild(slide);
          });
        }
        swiperEl.remove();
      });

      // After destroying swiper, the footer slide is on top of the child DOM list.
      // Push the footer slide on mobile to the bottom of the DOM list.
      const footerSlide = this.container.querySelector('.shopify-section--footer');
      if (footerSlide) this.container.append(footerSlide);

      this.wrapper = null;
      this.slides = [];
      this.editorialContainer = null;
    }

    destroy() {
      window._swiperIsTransitioning = false;
      clearTimeout(this.footerUnlockTimer);
      this.isFooterRevealed = false;
      this.isSwiperInputLocked = false;
      this.isChildLocked = false;
      document.body.classList.remove(
        this.classes.editorialActive,
        this.classes.pdpTransitioning,
        this.classes.pdpPinned,
        this.classes.footerRevealed
      );
      this.state = FullpageScrollController.states.PDP_IDLE;
      if (this.pdpSection) {
        this.pdpSection.removeAttribute('aria-hidden');
      }
      if (this.swiper) {
        try {
          this.swiper.destroy(true, true);
        } catch (e) {
          console.log('errors: ', e);
        }
        this.swiper = null;
      }
      this.resetDOMElements();
      if (this.abortController) {
        this.abortController.abort();
        this.abortController = new AbortController();
      }
    }
  }

  window.FullpageScrollController = FullpageScrollController;
  window.FullpageScroll = FullpageScrollController;

  const initFullpageScroll = () => {
    if (!window.fullpageScrollInstance) {
      window.fullpageScrollInstance = new FullpageScrollController();
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initFullpageScroll);
  } else {
    initFullpageScroll();
  }
}
