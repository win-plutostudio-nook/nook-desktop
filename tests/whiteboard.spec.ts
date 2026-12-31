import { test, expect } from "@playwright/test";
test("inline writing, frame growth and connector labels", async ({
  page: p,
}) => {
  await p.goto("/");
  await p.locator("nav").getByText("白板").click();
  await p.getByText("新建白板").click();
  await p.getByLabel("白板名称").press("Enter");
  const canvas = p.locator(".nb-surface"),
    edit = p.locator(".nb-editor"),
    marks = canvas.locator("[data-shape]");
  const { x, y } = (await canvas.boundingBox())!;
  const dbl = (a: number, b: number) => p.mouse.dblclick(x + a, y + b);
  const draw = async (
    tool: string,
    a: number,
    b: number,
    c: number,
    d: number,
  ) => {
    await p.getByTitle(tool, { exact: true }).click();
    await p.mouse.move(x + a, y + b);
    await p.mouse.down();
    await p.mouse.move(x + c, y + d, { steps: 6 });
    await p.mouse.up();
  };
  await dbl(150, 120);
  await expect(edit).toBeFocused();
  await edit.fill("中文");
  await edit.press("Shift+Enter");
  await p.keyboard.insertText("Nook");
  await edit.press("Enter");
  await expect(marks).toHaveText("中文Nook");
  await dbl(160, 130);
  await edit.fill("取消");
  await edit.press("Escape");
  await expect(marks).toHaveText("中文Nook");
  await dbl(160, 130);
  await edit.fill("");
  await edit.press("Enter");
  await expect(marks).toHaveCount(0);
  await draw("矩形", 150, 200, 300, 260);
  await dbl(150, 230);
  await edit.fill("一二三四五六七八九十十一十二");
  await edit.press("Enter");
  await expect(marks.locator("text").nth(2)).toBeVisible();
  await draw("椭圆", 600, 170, 760, 290);
  await dbl(680, 230);
  await edit.fill("终点");
  await p.mouse.click(x + 420, y + 420);
  await draw("直线", 225, 230, 680, 230);
  await dbl(400, 230);
  await edit.fill("连接");
  await edit.press("Enter");
  const link = marks.nth(2);
  await expect(link).toHaveText("连接");
  await expect(link.locator("clipPath")).toHaveCount(1);
  const before = await link.getAttribute("transform");
  await draw("选择", 225, 230, 255, 270);
  expect(await link.getAttribute("transform")).not.toBe(before);
  await p.getByTitle("撤销").click();
  await expect(link).toHaveAttribute("transform", before!);
  await p.getByTitle("重做").click();
  await expect(link).toHaveText("连接");
  await draw("箭头", 150, 470, 550, 470);
  await dbl(350, 470);
  await edit.fill("箭头文字");
  await edit.press("Enter");
  await dbl(350, 470);
  await edit.fill("");
  await edit.press("Enter");
  await expect(marks.nth(3)).toHaveText("");
  await draw("菱形", 540, 380, 800, 550);
  await dbl(670, 465);
  await edit.fill("决定");
  await edit.press("Enter");
  await expect(marks.nth(4)).toHaveText("决定");
  await p.reload();
  await p.locator("nav").getByText("白板").click();
  await expect(link).toHaveText("连接");
});
