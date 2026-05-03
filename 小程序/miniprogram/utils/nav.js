function getNavigationMetrics() {
  const systemInfo = wx.getSystemInfoSync();
  const statusBarHeight = systemInfo.statusBarHeight || 0;
  let navBarHeight = 44;
  let navSideWidth = 88;

  try {
    const menuButton = wx.getMenuButtonBoundingClientRect();

    if (menuButton && menuButton.width && menuButton.height) {
      const verticalInset = Math.max(0, menuButton.top - statusBarHeight);
      navBarHeight = Math.max(44, menuButton.height + verticalInset * 2);
      navSideWidth = Math.max(88, Math.round(systemInfo.windowWidth - menuButton.left));
    }
  } catch {}

  return {
    navBarHeight,
    navSideWidth,
    statusBarHeight,
  };
}

module.exports = {
  getNavigationMetrics,
};
