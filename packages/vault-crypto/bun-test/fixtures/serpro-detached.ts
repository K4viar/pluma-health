import { sign, type KeyObject } from "node:crypto";
import * as asn1 from "asn1js";
import { ContentInfo, SignedData, SignedAndUnsignedAttributes } from "pkijs";
import { createPadesCms, type PadesTrust } from "../../src/pades-cms";

// Synthetic-only DER construction for the existing AD-RB CAdES policy test.
export async function syntheticSerproCms(
  content: Buffer,
  leaf: Buffer,
  key: KeyObject,
  trust: PadesTrust,
  at?: Date,
) {
  const created = await createPadesCms(
    content,
    leaf,
    "12345678909",
    trust,
    async (attributes) => sign("sha256", attributes, key),
    at,
  );
  const info = new ContentInfo({
    schema: asn1.fromBER(Uint8Array.from(created.cms).buffer).result,
  });
  const data = new SignedData({ schema: info.content });
  const signer = data.signerInfos[0]!;
  const attrs = signer.signedAttrs!.attributes;
  const policy = attrs.find((item) => item.type === "1.2.840.113549.1.9.16.2.15")!;
  policy.values = [
    new asn1.Sequence({
      value: [
        new asn1.ObjectIdentifier({ value: "2.16.76.1.7.1.1.2.3" }),
        new asn1.Sequence({
          value: [
            new asn1.Sequence({
              value: [new asn1.ObjectIdentifier({ value: "2.16.840.1.101.3.4.2.1" })],
            }),
            new asn1.OctetString({
              valueHex: Uint8Array.from(
                Buffer.from(
                  "b16e88bbf77322a67995b79078778ed3d0ea7c88587b6f6d518b715e8f76a3d5",
                  "hex",
                ),
              ).buffer,
            }),
          ],
        }),
      ],
    }),
  ];
  const ordered = attrs.toSorted((a, b) =>
    Buffer.compare(Buffer.from(a.toSchema().toBER()), Buffer.from(b.toSchema().toBER())),
  );
  const encoded = new asn1.Set({ value: ordered.map((item) => item.toSchema()) }).toBER();
  signer.signedAttrs = new SignedAndUnsignedAttributes({
    type: 0,
    attributes: ordered,
    encodedValue: encoded,
  });
  signer.signature = new asn1.OctetString({
    valueHex: Uint8Array.from(sign("sha256", Buffer.from(encoded), key)).buffer,
  });
  return Buffer.from(
    new ContentInfo({ contentType: ContentInfo.SIGNED_DATA, content: data.toSchema(true) })
      .toSchema()
      .toBER(),
  );
}
