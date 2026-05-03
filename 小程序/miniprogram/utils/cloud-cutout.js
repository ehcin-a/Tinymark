const { getFileName } = require("./tinymark");

let cloudInitialized = false;

function ensureCloudReady() {
  if (!wx.cloud) {
    throw new Error("\u5f53\u524d\u5c0f\u7a0b\u5e8f\u6ca1\u6709\u542f\u7528\u4e91\u5f00\u53d1\u3002");
  }

  if (!cloudInitialized) {
    wx.cloud.init({
      traceUser: true,
    });
    cloudInitialized = true;
  }
}

function safeCloudPathName(filePath) {
  return getFileName(filePath)
    .replace(/[^\w.\-\u4e00-\u9fa5]/g, "_")
    .slice(0, 80);
}

function uploadMarkSource(filePath) {
  ensureCloudReady();

  return new Promise((resolve, reject) => {
    wx.cloud.uploadFile({
      cloudPath: `tinymark/source/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}-${safeCloudPathName(filePath)}`,
      filePath,
      fail: () => reject(new Error("mark \u4e0a\u4f20\u4e91\u7aef\u5931\u8d25\u3002")),
      success: resolve,
    });
  });
}

function callRemoveBackground(fileID, fileName, settings) {
  ensureCloudReady();

  return new Promise((resolve, reject) => {
    wx.cloud.callFunction({
      data: {
        apiKey: String((settings && settings.removeBgApiKey) || "").trim(),
        fileID,
        fileName,
        u2netpServiceUrl: String((settings && settings.u2netpServiceUrl) || "").trim(),
      },
      fail: () => reject(new Error("\u7cbe\u786e\u62a0\u56fe\u4e91\u51fd\u6570\u8c03\u7528\u5931\u8d25\u3002")),
      name: "removeBackground",
      success: (response) => {
        const result = response.result || {};

        if (!result.success || !result.fileID) {
          reject(new Error(result.error || "\u7cbe\u786e\u62a0\u56fe\u5931\u8d25\u3002"));
          return;
        }

        resolve(result.fileID);
      },
    });
  });
}

function downloadCloudFile(fileID) {
  ensureCloudReady();

  return new Promise((resolve, reject) => {
    wx.cloud.downloadFile({
      fail: () => reject(new Error("\u7cbe\u786e\u62a0\u56fe\u7ed3\u679c\u4e0b\u8f7d\u5931\u8d25\u3002")),
      fileID,
      success: (response) => resolve(response.tempFilePath),
    });
  });
}

function deleteCloudFiles(fileList) {
  const cleanList = fileList.filter(Boolean);

  if (!cleanList.length || !wx.cloud) {
    return;
  }

  wx.cloud.deleteFile({
    fileList: cleanList,
  });
}

async function removeBackgroundWithCloud(filePath, settings) {
  const uploaded = await uploadMarkSource(filePath);
  let resultFileID = "";

  try {
    resultFileID = await callRemoveBackground(
      uploaded.fileID,
      safeCloudPathName(filePath),
      settings,
    );
    return await downloadCloudFile(resultFileID);
  } finally {
    deleteCloudFiles([uploaded.fileID, resultFileID]);
  }
}

module.exports = {
  removeBackgroundWithCloud,
};
