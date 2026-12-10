// Test assemblies in the storage of SolidWorks 2015 and later, written from a component tree in XML: one section,
// swXmlContents/COMPINSTANCETREE, which is all Mill reads from an assembly. A section is the marker 14 00 06 00 08 00,
// eight bytes Mill does not read, the u32 sizes of the deflated and of the inflated data and of the name, the name
// with the two halves of each byte swapped, then the data as raw deflate.
import zlib from "node:zlib";

/** The bytes of a SolidWorks assembly file whose component tree is `xml`. */
export function makeSldasm(xml) {
  const data = Buffer.from(xml, "utf8");
  const packed = zlib.deflateRawSync(data);
  const name = Buffer.from("swXmlContents/COMPINSTANCETREE", "latin1").map((c) => ((c << 4) | (c >> 4)) & 255);
  const head = Buffer.alloc(26);
  Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00]).copy(head, 0);
  head.writeUInt32LE(packed.length, 14);
  head.writeUInt32LE(data.length, 18);
  head.writeUInt32LE(name.length, 22);
  return Buffer.concat([head, Buffer.from(name), packed]);
}

/**
 * The component tree of a small assembly: `parts` are [component name, file name, swTransform (16 numbers, meters),
 * flags] with flags "suppressed" or "hidden"; `sub` places a sub-assembly holding more such parts.
 */
export function treeXml(parts, sub = null) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const files = new Map();
  const fileId = (file, type) => {
    if (!files.has(file)) files.set(file, { id: 100 + files.size, type });
    return files.get(file).id;
  };
  const top = fileId("Top.SLDASM", "ASSEMBLY");
  const models = [];
  const refs = (list) =>
    list.map(([name, file, t, flags = ""], k) => {
      const model = 200 + models.length;
      models.push(`<swModel id="${model}" swName="m" swConfigurationName="Default" swFileRef="${fileId(file, "PART")}"/>`);
      return `<swReference id="${300 + k}" swName="${esc(name)}" swReferenceNumber="1" swIsVirtualComponent="NO" swConfigurationName="Default" swSuppressed="${flags.includes("suppressed") ? "YES" : "NO"}" swHidden="${flags.includes("hidden") ? "YES" : "NO"}" swModelRef="${model}" swTransform="${t.join(" ")}"/>`;
    });
  let subRef = "";
  if (sub) {
    const inner = refs(sub.parts).join("\n");
    models.push(`<swModel id="250" swName="${esc(sub.name)}" swConfigurationName="Default" swFileRef="${fileId(`${sub.name}.SLDASM`, "ASSEMBLY")}">\n${inner}\n</swModel>`);
    subRef = `<swReference id="400" swName="${esc(sub.name)}" swReferenceNumber="1" swIsVirtualComponent="NO" swConfigurationName="Default" swSuppressed="NO" swHidden="NO" swModelRef="250" swTransform="${sub.transform.join(" ")}"/>`;
  }
  const topRefs = refs(parts).join("\n");
  const header = [...files].map(([file, f]) => `<swFile id="${f.id}" swDocType="${f.type}" swPath="C:\\Vault\\${esc(file)}"/>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<swSolidWorks xmlns="http://www.solidworks.com/sw2003/schema" swVersion="17000">
<swHeader>
${header}
</swHeader>
<swModelList>
${models.join("\n")}
<swModel id="199" swName="Top" swConfigurationName="Default" swFileRef="${top}">
${topRefs}
${subRef}
</swModel>
</swModelList>
</swSolidWorks>`;
}
