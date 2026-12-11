# 业务语义（可复用步骤组）

语义把「一段可复用的业务操作」做成一等资源，多个用例共用。

## 文件格式

```markdown
---
name: 登录中台
description: 中台统一登录
params:
  - name: 企业id
    required: true
  - name: 账号
    required: true
  - name: 密码
    required: true
---
打开中台系统 https://app.example.com/wel/index 使用企业id【{{企业id}}】，账号【{{账号}}】，密码【{{密码}}】完成登录
```

## 引用

```markdown
1. {{登录中台}} 企业id=10000001 账号=10000002 密码={{密码}}
```

## 展开规则

- **解析期展开**（不是运行期）：`GET /api/cases/{id}` 返回的计划里能看到展开后的每一行；
- 语义内部只认形参 `{{param}}`，不认数据集列；数据集列只在**调用点**传入；
- 语义可嵌套，但只能引用**同层或更高层**的语义（L3 可引 L0，L0 不可引 L3）；
- 缺必填参数报 `SEMANTIC_PARAM_MISSING`；传未声明参数报 `SEMANTIC_PARAM_UNKNOWN`。

## 影响面

修改一个公共语义会影响所有引用它的用例。改前先跑引用扫描（见 `asset-hierarchy.md`）。