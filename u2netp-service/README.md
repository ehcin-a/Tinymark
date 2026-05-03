# tinymark U2NetP 服务

微信云函数不适合直接跑 U2NetP。这个目录是独立的 Node 服务，部署到云托管、Render、Railway、自己的服务器都可以。

本地启动：

```bash
npm install
npm start
```

健康检查：

```text
http://localhost:8787/
http://localhost:8787/health
```

注意：小程序通过云函数调用这个服务，所以地址不能填 `localhost` 或局域网 IP，必须是云函数能访问到的公网 `https` 地址。

小程序设置里的 U2NetP 服务地址填写：

```text
https://你的服务域名/
```

接口说明：

- 方法：`POST`
- 表单字段：`image_file`
- 返回：透明背景 PNG
